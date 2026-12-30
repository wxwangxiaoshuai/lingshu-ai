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
      maxDesktopNodes: 1,
      maxSocialAccounts: 3,
      freeStorageGb: 2,
      cloudConcurrencyLimit: 1,
      kbLimitPerTenant: 5,
      kbIngestConcurrency: 1,
      mediaAsyncConcurrency: 1,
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
      maxDesktopNodes: 1,
      maxSocialAccounts: 3,
      freeStorageGb: 2,
      cloudConcurrencyLimit: 1,
      kbLimitPerTenant: 5,
      kbIngestConcurrency: 1,
      mediaAsyncConcurrency: 1,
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
        maxDesktopNodes: 500,
        freeStorageGb: 1000,
        creditPackDiscountBps: 8_000,
      },
      now,
    });
    expect(enterpriseSnap.maxDesktopNodes).toBe(500);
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

  it('AC-07 / BR-10: 四档套餐全量放开 8 位正式员工，并保留显式 allowTempHire 引擎能力回归', () => {
    const now = new Date('2026-12-05T00:00:00Z');
    const trialSnap = buildTenantEntitlementsSnapshot({ planCode: 'TRIAL', subscriptionStatus: 'TRIAL', now });
    const liteSnap = buildTenantEntitlementsSnapshot({ planCode: 'LITE', subscriptionStatus: 'ACTIVE', now });
    const proSnap = buildTenantEntitlementsSnapshot({ planCode: 'PRO', subscriptionStatus: 'ACTIVE', now });
    const enterpriseSnap = buildTenantEntitlementsSnapshot({ planCode: 'ENTERPRISE', subscriptionStatus: 'ACTIVE', now });
    const frozenSnap = buildTenantEntitlementsSnapshot({ planCode: 'PRO', subscriptionStatus: 'FROZEN_READONLY', now });

    // 907 新基线：四档套餐全量放开全部 8 位正式员工，关闭默认临时雇佣
    for (const snap of [trialSnap, liteSnap, proSnap, enterpriseSnap]) {
      expect(snap.allowTempHire).toBe(false);
      expect(snap.enabledAgents).toHaveLength(8);
      expect(snap.enabledAgents).not.toContain('growth_trial');
      expect(snap.enabledAgents).not.toContain('live_host');
      expect(snap.enabledAgents).not.toContain('voice_outbound');
      for (const code of ['orchestrator', 'acquisition', 'geo', 'wecom_basic', 'radar', 'private_skill', 'multi_store_brain', 'legal']) {
        expect(checkAgentAccess(snap, code)).toEqual({ decision: 'INCLUDED' });
      }
      expect(checkAgentAccess(snap, 'voice_outbound')).toEqual({
        decision: 'DENIED',
        reasonCode: 'TEMP_HIRE_NOT_ALLOWED',
      });
    }

    // 显式注入 allowTempHire: true 与 tempHireableAgents 时，底层临时雇佣引擎仍正常工作
    const tempHireSnap = buildTenantEntitlementsSnapshot({
      planCode: 'LITE',
      subscriptionStatus: 'ACTIVE',
      planQuotaOverride: {
        allowTempHire: true,
        enabledAgents: ['orchestrator', 'acquisition'],
      },
      now,
    });
    const tempHirePolicy = {
      enabledAgents: ['orchestrator', 'acquisition'],
      tempHireableAgents: ['voice_outbound'],
    };
    expect(checkAgentAccess(tempHireSnap, 'voice_outbound', tempHirePolicy)).toEqual({
      decision: 'TEMP_HIRE_ALLOWED',
      meterKey: AGENT_TEMP_HIRE_METER_KEY,
    });
    expect(checkAgentAccess(tempHireSnap, 'unknown_agent', tempHirePolicy)).toEqual({
      decision: 'DENIED',
      reasonCode: 'AGENT_NOT_HIREABLE',
    });

    expect(checkAgentAccess(frozenSnap, 'orchestrator')).toEqual({
      decision: 'DENIED',
      reasonCode: 'SUBSCRIPTION_INACTIVE',
    });
  });

  it('W2-5b D7: checkAgentAccess 优先读取 985 套餐正向配置，仅在 customEnabledAgentsOverride 时以定制为准', () => {
    const now = new Date('2026-12-10T00:00:00Z');
    const liteTempHireSnap = buildTenantEntitlementsSnapshot({
      planCode: 'LITE',
      subscriptionStatus: 'ACTIVE',
      planQuotaOverride: { allowTempHire: true },
      now,
    });
    const dynamicPolicy = {
      enabledAgents: ['orchestrator', 'acquisition', 'custom_sales_bot'],
      tempHireableAgents: ['radar', 'custom_vip_bot'],
    };

    // 动态套餐新增的 custom_sales_bot 对老租户实时生效
    expect(checkAgentAccess(liteTempHireSnap, 'custom_sales_bot', dynamicPolicy)).toEqual({ decision: 'INCLUDED' });
    // 显式开启 allowTempHire 时动态可临时雇佣池生效
    expect(checkAgentAccess(liteTempHireSnap, 'custom_vip_bot', dynamicPolicy)).toEqual({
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
      maxDesktopNodes: 0,
      maxSocialAccounts: -3,
    });
    expect(quota.maxDesktopNodes).toBe(3);
    expect(quota.maxSocialAccounts).toBe(15);
    expect(quota.freeStorageGb).toBe(20);
  });
});
