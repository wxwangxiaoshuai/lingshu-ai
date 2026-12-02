import { describe, expect, it } from 'vitest';
import { buildDefaultTrialEntitlementsSnapshot, resolveTenantQuota } from './quota.js';

describe('resolveTenantQuota', () => {
  it('空对象或缺失字段时兜底为 KYB_TRIAL 配额', () => {
    expect(resolveTenantQuota(null)).toEqual({
      planCode: 'KYB_TRIAL',
      planName: '认证体验版',
      maxStores: 1,
      maxSubAccounts: 1,
      maxDesktopNodes: 1,
      maxSocialAccounts: 2,
    });
    expect(resolveTenantQuota({})).toEqual(resolveTenantQuota(undefined));
  });

  it('构建默认体验版快照并可正确解析', () => {
    const snap = buildDefaultTrialEntitlementsSnapshot();
    expect(snap).toEqual({
      planCode: 'KYB_TRIAL',
      maxStores: 1,
      maxSubAccounts: 1,
      maxDesktopNodes: 1,
      maxSocialAccounts: 2,
    });
    expect(resolveTenantQuota(snap).maxStores).toBe(1);
    expect(resolveTenantQuota(snap).maxSubAccounts).toBe(1);
  });

  it('优先使用快照中的自定义叠加配额（支持 Add-on）', () => {
    const quota = resolveTenantQuota({
      planCode: 'GROWTH',
      maxStores: 5,
      maxSubAccounts: 15,
    });
    expect(quota.planCode).toBe('GROWTH');
    expect(quota.planName).toBe('全域增长版');
    expect(quota.maxStores).toBe(5);
    expect(quota.maxSubAccounts).toBe(15);
    expect(quota.maxDesktopNodes).toBe(2);
    expect(quota.maxSocialAccounts).toBe(15);
  });

  it('非法配额数字回退到对应套餐基准值', () => {
    const quota = resolveTenantQuota({
      planCode: 'STARTER',
      maxStores: 0,
      maxSubAccounts: -3,
    });
    expect(quota.maxStores).toBe(1);
    expect(quota.maxSubAccounts).toBe(3);
  });
});
