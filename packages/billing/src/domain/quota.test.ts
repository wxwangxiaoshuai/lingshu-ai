import { describe, expect, it } from 'vitest';
import {
  AGENT_TEMP_HIRE_METER_KEY,
  buildDefaultTrialEntitlementsSnapshot,
  buildTenantEntitlementsSnapshot,
  checkAgentAccess,
  resolveTenantQuota,
} from './quota.js';

describe('resolveTenantQuota, buildTenantEntitlementsSnapshot & checkAgentAccess (v2)', () => {
  it('空对象或缺失字段时兜底为 TRIAL 防滥用软上限基线', () => {
    expect(resolveTenantQuota(null)).toEqual({
      planCode: 'TRIAL',
      planName: '面试体验版',
      maxStores: 3,
      maxSubAccounts: 10,
      maxDesktopNodes: 2,
      maxSocialAccounts: 10,
      freeStorageGb: 2,
      cloudConcurrencyLimit: 1,
      creditPackDiscountBps: 10_000,
      carryoverRateBps: 0,
      allowTempHire: false,
    });
    expect(resolveTenantQuota({})).toEqual(resolveTenantQuota(undefined));
  });

  it('构建默认体验版快照并可正确解析 freeStorageGb 等扩展字段', () => {
    const snap = buildDefaultTrialEntitlementsSnapshot();
    expect(snap).toMatchObject({
      planCode: 'TRIAL',
      subscriptionStatus: 'INACTIVE',
      maxStores: 3,
      maxSubAccounts: 10,
      maxDesktopNodes: 2,
      maxSocialAccounts: 10,
      freeStorageGb: 2,
      cloudConcurrencyLimit: 1,
      creditPackDiscountBps: 10_000,
      carryoverRateBps: 0,
      allowTempHire: false,
      canExecuteActiveAiTasks: false,
    });
    expect('maxStorageGb' in snap).toBe(false);
    expect(resolveTenantQuota(snap).freeStorageGb).toBe(2);
  });

  it('buildTenantEntitlementsSnapshot 应支持大客户人工定制覆写并正确派生 AI 执行权', () => {
    const now = new Date('2026-12-05T00:00:00Z');
    const enterpriseSnap = buildTenantEntitlementsSnapshot({
      planCode: 'ENTERPRISE',
      subscriptionStatus: 'ACTIVE',
      planQuotaOverride: {
        maxStores: 500,
        freeStorageGb: 1000,
        creditPackDiscountBps: 8_000,
      },
      now,
    });
    expect(enterpriseSnap.maxStores).toBe(500);
    expect(enterpriseSnap.freeStorageGb).toBe(1000);
    expect(enterpriseSnap.creditPackDiscountBps).toBe(8_000);
    expect(enterpriseSnap.carryoverRateBps).toBe(5_000);
    expect(enterpriseSnap.canExecuteActiveAiTasks).toBe(true);

    const frozenSnap = buildTenantEntitlementsSnapshot({
      planCode: 'PRO',
      subscriptionStatus: 'FROZEN_READONLY',
      now,
    });
    expect(frozenSnap.canExecuteActiveAiTasks).toBe(false);
  });

  it('AC-07 / BR-10: checkAgentAccess 应精确判定 INCLUDED / TEMP_HIRE_ALLOWED / DENIED', () => {
    const now = new Date('2026-12-05T00:00:00Z');
    const trialSnap = buildTenantEntitlementsSnapshot({ planCode: 'TRIAL', subscriptionStatus: 'TRIAL', now });
    const liteSnap = buildTenantEntitlementsSnapshot({ planCode: 'LITE', subscriptionStatus: 'ACTIVE', now });
    const proSnap = buildTenantEntitlementsSnapshot({ planCode: 'PRO', subscriptionStatus: 'ACTIVE', now });
    const frozenSnap = buildTenantEntitlementsSnapshot({ planCode: 'PRO', subscriptionStatus: 'FROZEN_READONLY', now });

    expect(checkAgentAccess(liteSnap, 'acquisition')).toEqual({ decision: 'INCLUDED' });
    expect(checkAgentAccess(liteSnap, 'voice_outbound')).toEqual({
      decision: 'TEMP_HIRE_ALLOWED',
      meterKey: AGENT_TEMP_HIRE_METER_KEY,
    });
    expect(checkAgentAccess(liteSnap, 'unknown_agent')).toEqual({
      decision: 'DENIED',
      reasonCode: 'AGENT_NOT_HIREABLE',
    });

    expect(checkAgentAccess(trialSnap, 'voice_outbound')).toEqual({
      decision: 'DENIED',
      reasonCode: 'TEMP_HIRE_NOT_ALLOWED',
    });
    expect(checkAgentAccess(proSnap, 'voice_outbound')).toEqual({ decision: 'INCLUDED' });
    expect(checkAgentAccess(frozenSnap, 'orchestrator')).toEqual({
      decision: 'DENIED',
      reasonCode: 'SUBSCRIPTION_INACTIVE',
    });
  });

  it('W2-5b D7: checkAgentAccess 优先读取 985 套餐正向配置，仅在 customEnabledAgentsOverride 时以定制为准', () => {
    const now = new Date('2026-12-10T00:00:00Z');
    const liteSnap = buildTenantEntitlementsSnapshot({ planCode: 'LITE', subscriptionStatus: 'ACTIVE', now });
    const dynamicPolicy = {
      enabledAgents: ['orchestrator', 'acquisition', 'custom_sales_bot'],
      tempHireableAgents: ['radar', 'custom_vip_bot'],
    };

    // 动态套餐新增的 custom_sales_bot 对老租户实时生效
    expect(checkAgentAccess(liteSnap, 'custom_sales_bot', dynamicPolicy)).toEqual({ decision: 'INCLUDED' });
    // 动态可临时雇佣池生效
    expect(checkAgentAccess(liteSnap, 'custom_vip_bot', dynamicPolicy)).toEqual({
      decision: 'TEMP_HIRE_ALLOWED',
      meterKey: AGENT_TEMP_HIRE_METER_KEY,
    });

    // 企业版显式定制 enabledAgents 时，customEnabledAgentsOverride=true 优先于套餐配置
    const customEnt = buildTenantEntitlementsSnapshot({
      planCode: 'ENTERPRISE',
      subscriptionStatus: 'ACTIVE',
      planQuotaOverride: {
        enabledAgents: ['orchestrator', 'only_custom_agent'],
        customEnabledAgentsOverride: true,
      },
      now,
    });
    expect(customEnt.customEnabledAgentsOverride).toBe(true);
    expect(checkAgentAccess(customEnt, 'only_custom_agent', dynamicPolicy)).toEqual({ decision: 'INCLUDED' });
    expect(checkAgentAccess(customEnt, 'custom_sales_bot', dynamicPolicy)).toEqual({
      decision: 'DENIED',
      reasonCode: 'TEMP_HIRE_NOT_ALLOWED',
    });
  });

  it('非法配额数字回退到对应套餐基准值', () => {
    const quota = resolveTenantQuota({
      planCode: 'LITE',
      maxStores: 0,
      maxSubAccounts: -3,
    });
    expect(quota.maxStores).toBe(50);
    expect(quota.maxSubAccounts).toBe(200);
    expect(quota.freeStorageGb).toBe(20);
  });
});
