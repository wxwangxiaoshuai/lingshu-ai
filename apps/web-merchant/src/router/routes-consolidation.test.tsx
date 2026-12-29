import { describe, expect, it } from 'vitest';
import { getAiAgentDisplay } from '@lingshu/shared';
import { MERCHANT_PRIMARY_ROUTES, MERCHANT_SETTINGS_ROUTES } from './routes';

describe('907 商家端入口级收口与退役员工回放兜底（AC-07 / AC-08）', () => {
  it('一级导航不含直播与外呼（reach），设置子路由不含企业认证（kyb）且移除 kyb.submit 守卫', () => {
    expect(MERCHANT_PRIMARY_ROUTES.some((r) => r.id === 'reach' || r.path === '/reach')).toBe(false);
    expect(MERCHANT_SETTINGS_ROUTES.some((r) => r.id === 'kyb' || r.path === '/settings/kyb')).toBe(false);

    const settingsRoute = MERCHANT_PRIMARY_ROUTES.find((r) => r.id === 'settings');
    expect(settingsRoute).toBeDefined();
    expect(settingsRoute?.requiredPermissions).not.toContain('kyb.submit');
    expect(settingsRoute?.description).not.toContain('企业认证');
  });

  it('历史会话遇到已退役 growth_trial 时平滑降级展示，不崩溃', () => {
    const retired = getAiAgentDisplay('growth_trial');
    expect(retired.name).toBe('历史体验员工');
    expect(getAiAgentDisplay('private_skill').name).toBe('AI 销冠教练');
    expect(getAiAgentDisplay('wecom_basic').name).toBe('企微私域管家');
    expect(getAiAgentDisplay('radar').name).toBe('全域拓客雷达');
    expect(getAiAgentDisplay('multi_store_brain').name).toBe('经营分析大脑');
  });
});
