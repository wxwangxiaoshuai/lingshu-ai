import { describe, expect, it } from 'vitest';
import {
  buildDefaultTrialEntitlementsSnapshot,
  buildTenantEntitlementsSnapshot,
  resolveTenantQuota,
} from './quota.js';

describe('resolveTenantQuota & buildTenantEntitlementsSnapshot', () => {
  it('空对象或缺失字段时兜底为 TRIAL 配额', () => {
    expect(resolveTenantQuota(null)).toEqual({
      planCode: 'TRIAL',
      planName: '新手体验版',
      maxStores: 1,
      maxSubAccounts: 1,
      maxDesktopNodes: 1,
      maxSocialAccounts: 2,
      maxStorageGb: 5,
    });
    expect(resolveTenantQuota({})).toEqual(resolveTenantQuota(undefined));
  });

  it('构建默认体验版快照并可正确解析', () => {
    const snap = buildDefaultTrialEntitlementsSnapshot();
    expect(snap).toMatchObject({
      planCode: 'TRIAL',
      subscriptionStatus: 'INACTIVE',
      maxStores: 1,
      maxSubAccounts: 1,
      maxDesktopNodes: 1,
      maxSocialAccounts: 2,
      maxStorageGb: 5,
      canExecuteActiveAiTasks: false,
    });
    expect(resolveTenantQuota(snap).maxStores).toBe(1);
    expect(resolveTenantQuota(snap).maxSubAccounts).toBe(1);
    expect(resolveTenantQuota(snap).maxStorageGb).toBe(5);
  });

  it('buildTenantEntitlementsSnapshot 应仅在正式态叠加 Add-on 且准确派生 AI 执行权', () => {
    const now = new Date('2026-12-05T00:00:00Z');
    const activeSnap = buildTenantEntitlementsSnapshot({
      planCode: 'STARTER',
      subscriptionStatus: 'ACTIVE',
      activeAddons: [
        { quantity: 2, quotaSnapshot: { deltaStores: 1, deltaSubAccounts: 2 } },
        { quantity: 1, quotaSnapshot: { deltaStorageGb: 50 } },
      ],
      now,
    });
    expect(activeSnap.maxStores).toBe(3);
    expect(activeSnap.maxSubAccounts).toBe(7);
    expect(activeSnap.maxStorageGb).toBe(70);
    expect(activeSnap.canExecuteActiveAiTasks).toBe(true);

    const frozenSnap = buildTenantEntitlementsSnapshot({
      planCode: 'STARTER',
      subscriptionStatus: 'FROZEN_READONLY',
      activeAddons: [{ quantity: 2, quotaSnapshot: { deltaStores: 1, deltaSubAccounts: 2 } }],
      now,
    });
    expect(frozenSnap.maxStores).toBe(1);
    expect(frozenSnap.canExecuteActiveAiTasks).toBe(false);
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
    expect(quota.maxStorageGb).toBe(100);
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
