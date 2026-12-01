import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { StoreId, TenantId, UserId } from '@lingshu/shared';
import { App } from './App';
import {
  canSwitchOrManageStore,
  MerchantSessionProvider,
  type MerchantSessionOverride,
} from './session/merchant-session';

afterEach(() => {
  cleanup();
  globalThis.localStorage?.clear();
});

function renderMerchantApp(initialPath: string, override?: MerchantSessionOverride) {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <MerchantSessionProvider initialOverride={override}>
        <App />
      </MerchantSessionProvider>
    </MemoryRouter>,
  );
}

describe('@lingshu/web-merchant 商家端页面框架', () => {
  it('AC-01: tenant_owner 访问 / 自动重定向至 /workbench，展示 10 个一级入口与双账本摘要卡', () => {
    renderMerchantApp('/');

    expect(screen.getByRole('heading', { name: 'AI 经营总管家' })).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: '商家端主导航' });
    const links = nav.querySelectorAll('a');
    expect(links).toHaveLength(10);

    const workbenchLink = screen.getByRole('link', { name: 'AI 经营总管家' });
    expect(workbenchLink.getAttribute('aria-current')).toBe('page');

    expect(screen.getByText('12,800 点')).toBeTruthy();
    expect(screen.getByText('¥368.50')).toBeTruthy();
  });

  it('AC-01 & P1-01: 门店切换器在展开态与折叠态均可正常打开切换并持久化 currentStoreId', () => {
    renderMerchantApp('/workbench');

    // 展开态切换
    fireEvent.click(screen.getByRole('button', { name: /切换门店，当前为 静安旗舰店/ }));
    fireEvent.click(screen.getByRole('button', { name: '徐汇体验店' }));
    expect(screen.getByText('当前门店：徐汇体验店')).toBeTruthy();
    expect(globalThis.localStorage.getItem('ls.merchant.currentStoreId')).toBe('st_xuhui_02');

    // 收起导航栏进入折叠态，再次点击门店图标切回静安旗舰店
    fireEvent.click(screen.getByRole('button', { name: '收起导航栏' }));
    fireEvent.click(screen.getByRole('button', { name: /切换门店，当前为 徐汇体验店/ }));
    fireEvent.click(screen.getByRole('button', { name: '静安旗舰店' }));
    expect(screen.getByText('当前门店：静安旗舰店')).toBeTruthy();
    expect(globalThis.localStorage.getItem('ls.merchant.currentStoreId')).toBe('st_jingan_01');
  });

  it('AC-01 & P1-02: /settings 自动跳转首个有权子页，未知子路径 /settings/nonexistent 渲染 404', () => {
    renderMerchantApp('/settings');

    const subNav = screen.getByRole('navigation', { name: '设置子导航' });
    expect(subNav.querySelectorAll('a')).toHaveLength(5);
    expect(screen.getByRole('heading', { name: '门店管理即将上线' })).toBeTruthy();

    fireEvent.click(screen.getByRole('link', { name: '订阅与账本' }));
    expect(screen.getByRole('heading', { name: '订阅与账本即将上线' })).toBeTruthy();
    cleanup();

    renderMerchantApp('/settings/nonexistent');
    expect(screen.getByRole('heading', { name: '404 页面未找到' })).toBeTruthy();
  });

  it('AC-03: store_manager 访问 /settings 自动跳 /settings/billing（仅 2 个子 Tab），直达 /settings/stores 报 403', () => {
    const managerOverride: MerchantSessionOverride = {
      user: {
        id: 'usr_mgr_01' as UserId,
        name: '周店长',
        role: 'store_manager',
      },
    };

    renderMerchantApp('/settings', managerOverride);
    const subNav = screen.getByRole('navigation', { name: '设置子导航' });
    expect(subNav.querySelectorAll('a')).toHaveLength(2);
    expect(screen.getByRole('heading', { name: '订阅与账本即将上线' })).toBeTruthy();
    cleanup();

    renderMerchantApp('/settings/stores', managerOverride);
    expect(screen.getByRole('heading', { name: '403 无访问权限' })).toBeTruthy();
    expect(screen.getByText('当前角色：店长')).toBeTruthy();
  });

  it('AC-03: store_operator 自动裁剪无权导航与余额数字，直达 /settings/team 与 /knowledge 渲染 403', () => {
    const operatorOverride: MerchantSessionOverride = {
      user: {
        id: 'usr_op_01' as UserId,
        name: '陈小雨',
        role: 'store_operator',
      },
      stores: [{ id: 'st_only_01' as StoreId, name: '静安旗舰店' }],
    };

    renderMerchantApp('/workbench', operatorOverride);
    expect(screen.queryByRole('link', { name: '审批中心' })).toBeNull();
    expect(screen.queryByRole('link', { name: '知识库' })).toBeNull();
    expect(screen.queryByRole('link', { name: '设置' })).toBeNull();
    expect(screen.queryByText('12,800 点')).toBeNull();
    expect(screen.queryByRole('button', { name: /切换门店/ })).toBeNull();
    cleanup();

    renderMerchantApp('/settings/team', operatorOverride);
    expect(screen.getByRole('heading', { name: '403 无访问权限' })).toBeTruthy();
    expect(screen.getByText('当前角色：门店执行专员')).toBeTruthy();
    cleanup();

    renderMerchantApp('/knowledge', operatorOverride);
    expect(screen.getByRole('heading', { name: '403 无访问权限' })).toBeTruthy();
  });

  it('AC-03 & P2-01 & P2-04: 未知路由 404（上一步回退首页）、未登录全屏 401、套餐权益引导按角色展示', () => {
    renderMerchantApp('/unknown-page');
    expect(screen.getByRole('heading', { name: '404 页面未找到' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '上一步' }));
    expect(screen.getByRole('heading', { name: 'AI 经营总管家' })).toBeTruthy();
    cleanup();

    renderMerchantApp('/dashboard', { status: 'unauthenticated', user: null, tenant: null });
    expect(screen.getByRole('heading', { name: '401 未登录' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: '商家端主导航' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '立即登录' }));
    expect(screen.getByRole('heading', { name: '登录灵枢 AI 商家工作台' })).toBeTruthy();
    cleanup();

    // tenant_owner 访问未开通套餐功能可点击「查看套餐方案」
    renderMerchantApp('/reach', {
      tenant: {
        id: 'tn_starter_01' as TenantId,
        name: '基础版门店',
        planCode: 'STARTER',
        planName: '基础版',
        creditBalance: 1000,
        telecomBalanceMicros: 0,
        entitlementKeys: ['workbench', 'dashboard'],
      },
    });
    expect(screen.getByRole('heading', { name: '直播与外呼需升级套餐后开通' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '查看套餐方案' })).toBeTruthy();
    cleanup();

    // store_operator 无 billing.view 权限时不展示撞 403 的跳转按钮
    renderMerchantApp('/reach', {
      user: {
        id: 'usr_op_02' as UserId,
        name: '陈小雨',
        role: 'store_operator',
      },
      tenant: {
        id: 'tn_starter_01' as TenantId,
        name: '基础版门店',
        planCode: 'STARTER',
        planName: '基础版',
        creditBalance: 1000,
        telecomBalanceMicros: 0,
        entitlementKeys: ['workbench', 'dashboard'],
      },
    });
    expect(screen.getByText(/请联系企业主理人升级套餐后使用/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '查看套餐方案' })).toBeNull();
  });

  it('AC-04 & BR-03: /login 与 /register 渲染独立 AuthLayout；单店/多店判定符合规则', () => {
    renderMerchantApp('/login');
    expect(screen.getByRole('heading', { name: '登录灵枢 AI 商家工作台' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: '商家端主导航' })).toBeNull();
    cleanup();

    renderMerchantApp('/register');
    expect(screen.getByRole('heading', { name: '注册灵枢 AI 商家账号' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: '商家端主导航' })).toBeNull();

    const oneStore = [{ id: 'st_1' as StoreId, name: '门店 A' }];
    const twoStores = [...oneStore, { id: 'st_2' as StoreId, name: '门店 B' }];
    expect(canSwitchOrManageStore('store_operator', oneStore)).toBe(false);
    expect(canSwitchOrManageStore('store_manager', oneStore)).toBe(false);
    expect(canSwitchOrManageStore('tenant_owner', oneStore)).toBe(true);
    expect(canSwitchOrManageStore('store_operator', twoStores)).toBe(true);
  });
});
