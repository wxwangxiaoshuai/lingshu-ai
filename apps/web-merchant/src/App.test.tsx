import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreId, TenantId, UserId } from '@lingshu/shared';
import { toast } from '@lingshu/ui';
import { MERCHANT_STORE_STORAGE_KEY } from './api-client';
import { App } from './App';
import { bindRequest, resetBrowserContextForTest } from './session/browser-context';
import { ContextBoundary, revokePending } from './session/context-boundary';
import {
  canSwitchOrManageStore,
  MerchantSessionProvider,
  type MerchantSessionOverride,
} from './session/merchant-session';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  globalThis.localStorage?.clear();
  globalThis.sessionStorage?.clear();
  document.cookie = 'ls_exit=; Max-Age=0; Path=/; SameSite=Lax';
  resetBrowserContextForTest();
});

function renderMerchantApp(initialPath: string, override: MerchantSessionOverride = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialPath]}>
        <MerchantSessionProvider initialOverride={override}>
          <App />
        </MerchantSessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('@lingshu/web-merchant 商家端页面框架', () => {
  it('AC-01: tenant_owner 访问 / 自动重定向至 /workbench，侧栏直接展示 11 条已上线路由，账本摘要位于头像弹层', () => {
    renderMerchantApp('/');

    expect(screen.getByRole('heading', { level: 1, name: 'AI 经营总管家' })).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: '商家端主导航' });
    // 960 FR-02：主侧栏展示 11 条已上线路由，未上线路由收敛至「即将上线」弹出菜单
    const reachable = Array.from(nav.querySelectorAll('li > a')).map((a) => a.getAttribute('href'));
    expect(reachable.sort()).toEqual(
      ['/workbench', '/agents', '/reach', '/approvals', '/geo', '/viral', '/assets', '/knowledge', '/crm', '/scrm', '/settings'].sort(),
    );
    fireEvent.click(screen.getByRole('button', { name: /即将上线/ }));
    expect(screen.getByRole('link', { name: '经营驾驶舱' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '追爆中心' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'AI 搜索获客' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '线索中心' })).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    const current = screen
      .getAllByRole('link', { name: 'AI 经营总管家' })
      .find((a) => a.getAttribute('aria-current') === 'page');
    expect(current).toBeTruthy();

    // 套餐与双账本摘要迁入头像弹层
    fireEvent.click(screen.getByRole('button', { name: /账号菜单/ }));
    expect(screen.getByText('12,800 点')).toBeTruthy();
    expect(screen.getByText('¥368.50')).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

    // 首页：经营目标输入框（首页后续由独立 feature 重做）
    expect(screen.getByLabelText('消息')).toBeTruthy();
  });

  it('AC-01 & P1-01: 顶栏门店切换器可切换并持久化 currentStoreId', () => {
    renderMerchantApp('/workbench');

    fireEvent.click(screen.getByRole('button', { name: /切换门店，当前为 静安旗舰店/ }));
    fireEvent.click(screen.getByRole('button', { name: '徐汇体验店' }));
    expect(screen.getAllByText('徐汇体验店').length).toBeGreaterThanOrEqual(1);
    expect(globalThis.sessionStorage.getItem('ls.merchant.currentStoreId')).toBe('st_xuhui_02');

    // 再次打开切回静安旗舰店
    fireEvent.click(screen.getByRole('button', { name: /切换门店，当前为 徐汇体验店/ }));
    fireEvent.click(screen.getByRole('button', { name: '静安旗舰店' }));
    expect(screen.getAllByText('静安旗舰店').length).toBeGreaterThanOrEqual(1);
    expect(globalThis.sessionStorage.getItem('ls.merchant.currentStoreId')).toBe('st_jingan_01');
  });

  it('AC-01 & P1-02: /settings 自动跳转首个有权子页，未知子路径 /settings/nonexistent 渲染 404', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          data: {
            items: [
              {
                id: 'st_hq_01',
                name: '星辰总店',
                city: '上海',
                address: '南京西路 1 号',
                status: 'ACTIVE',
                activeMemberCount: 1,
                totalMemberCount: 1,
                isPrimary: true,
                createdAt: new Date().toISOString(),
              },
            ],
            activeCount: 1,
          },
          traceId: 'trc_st_1',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    renderMerchantApp('/settings');

    const subNav = screen.getByRole('navigation', { name: '设置子导航' });
    expect(subNav.querySelectorAll('a')).toHaveLength(8);
    expect(screen.getByRole('link', { name: '桌面执行端' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '合规与词库' })).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText('星辰总店')).toBeTruthy();
    });
    expect(screen.getByText(/营业中门店/)).toBeTruthy();

    fireEvent.click(screen.getByRole('link', { name: '订阅与账本' }));
    expect(screen.getByRole('link', { name: '订阅与账本' }).getAttribute('aria-current')).toBe('page');
    cleanup();

    renderMerchantApp('/settings/nonexistent');
    expect(screen.getByRole('heading', { name: '找不到这个页面' })).toBeTruthy();
  });

  it('AC-03: store_manager 访问 /settings 自动跳 /settings/billing，子导航含企业认证，直达 /settings/stores 报 403', () => {
    const managerOverride: MerchantSessionOverride = {
      user: {
        id: 'usr_mgr_01' as UserId,
        name: '周店长',
        role: 'store_manager',
      },
    };

    renderMerchantApp('/settings', managerOverride);
    const subNav = screen.getByRole('navigation', { name: '设置子导航' });
    expect(subNav.querySelectorAll('a')).toHaveLength(6);
    expect(screen.getByRole('link', { name: '桌面执行端' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '企业认证' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '合规与词库' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '订阅与账本' }).getAttribute('aria-current')).toBe('page');
    cleanup();

    renderMerchantApp('/settings/stores', managerOverride);
    expect(screen.getByRole('heading', { name: '你暂时没有访问权限' })).toBeTruthy();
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
    expect(screen.getByRole('link', { name: '审批中心' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: '知识库' })).toBeNull();
    expect(screen.queryByRole('link', { name: '设置' })).toBeNull();
    expect(screen.queryByText('12,800 点')).toBeNull();
    expect(screen.queryByRole('button', { name: /切换门店/ })).toBeNull();
    cleanup();

    renderMerchantApp('/settings/team', operatorOverride);
    expect(screen.getByRole('heading', { name: '你暂时没有访问权限' })).toBeTruthy();
    expect(screen.getByText('当前角色：门店执行专员')).toBeTruthy();
    cleanup();

    renderMerchantApp('/knowledge', operatorOverride);
    expect(screen.getByRole('heading', { name: '你暂时没有访问权限' })).toBeTruthy();
  });

  it('AC-03 & P2-01 & P2-04: 未知路由 404（上一步回退首页）、未登录自动跳转登录页、套餐权益引导按角色展示', async () => {
    renderMerchantApp('/unknown-page');
    expect(screen.getByRole('heading', { name: '找不到这个页面' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '返回上一页' }));
    expect(screen.getByRole('heading', { level: 1, name: 'AI 经营总管家' })).toBeTruthy();
    cleanup();

    renderMerchantApp('/dashboard', { status: 'unauthenticated', user: null, tenant: null });
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '登录商家工作台' })).toBeTruthy();
    });
    expect(screen.queryByRole('navigation', { name: '商家端主导航' })).toBeNull();
    cleanup();

    // tenant_owner 访问未开通套餐功能可点击「查看套餐方案」
    renderMerchantApp('/reach', {
      tenant: {
        id: 'tn_starter_01' as TenantId,
        name: '基础版门店',
        planCode: 'LITE',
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
        planCode: 'LITE',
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
    expect(screen.getByRole('heading', { name: '登录商家工作台' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: '商家端主导航' })).toBeNull();
    cleanup();

    renderMerchantApp('/register');
    expect(screen.getByRole('heading', { name: '注册商家账号' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: '商家端主导航' })).toBeNull();

    const oneStore = [{ id: 'st_1' as StoreId, name: '门店 A' }];
    const twoStores = [...oneStore, { id: 'st_2' as StoreId, name: '门店 B' }];
    expect(canSwitchOrManageStore('store_operator', oneStore)).toBe(false);
    expect(canSwitchOrManageStore('store_manager', oneStore)).toBe(false);
    expect(canSwitchOrManageStore('tenant_owner', oneStore)).toBe(true);
    expect(canSwitchOrManageStore('store_operator', twoStores)).toBe(true);
  });

  it('997/960 UI-01~03: 登录页复刻数字团队机甲舞台、双 Tab、注册页 6 字段、找回密码页完整渲染', () => {
    renderMerchantApp('/login', { status: 'unauthenticated', user: null, tenant: null });
    expect(screen.getByRole('heading', { name: /一个目标，\s*一支数字团队/ })).toBeTruthy();
    expect(screen.getByText('策划到店活动')).toBeTruthy();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['密码登录', '验证码登录']);
    expect(screen.getByRole('tab', { name: '密码登录' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByLabelText('登录密码')).toBeTruthy();
    expect(screen.getByRole('link', { name: '忘记密码？' }).getAttribute('href')).toBe('/forgot-password');
    expect(screen.getByRole('link', { name: '免费注册' }).getAttribute('href')).toBe('/register');

    fireEvent.mouseDown(screen.getByRole('tab', { name: '验证码登录' }), { button: 0 });
    expect(screen.getByRole('tab', { name: '验证码登录' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('button', { name: '获取验证码' })).toBeTruthy();

    expect(screen.queryByLabelText('登录密码')).toBeNull();
    // 960 FR-03：已清理默认勾选“记住我”与 4 个未开放占位登录方式
    expect(screen.queryByRole('checkbox', { name: '记住我' })).toBeNull();
    expect(screen.queryByRole('group', { name: '其他方式登录' })).toBeNull();
    cleanup();

    renderMerchantApp('/register', { status: 'unauthenticated', user: null, tenant: null });
    expect(screen.getByLabelText('手机号')).toBeTruthy();
    expect(screen.getByLabelText('短信验证码')).toBeTruthy();
    expect(screen.getByLabelText('登录密码')).toBeTruthy();
    expect(screen.getByLabelText('企业或品牌名称')).toBeTruthy();
    expect(screen.getByLabelText('主理人姓名')).toBeTruthy();
    expect(screen.getByLabelText('所属行业')).toBeTruthy();
    cleanup();

    renderMerchantApp('/forgot-password', { status: 'unauthenticated', user: null, tenant: null });
    expect(screen.getByRole('heading', { name: '找回登录密码' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '重置密码' })).toBeTruthy();
  });

  it('987 AC-07: 未认证主理人不再看到返积分福利条，直播/外呼原位打开认证弹窗', async () => {
    const unverifiedTenant = {
      id: 'tn_unverified_01' as TenantId,
      name: '新注册餐饮',
      status: 'INACTIVE' as const,
      planCode: 'TRIAL' as const,
      planName: '体验版',
      creditBalance: 0,
      telecomBalanceMicros: 0,
      entitlementKeys: ['workbench', 'reach', 'dashboard'],
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('verification-check')) {
        return new Response(JSON.stringify({
          ok: false,
          error: { code: 'TENANT_UNVERIFIED', message: '请先完成企业认证', action: 'COMPLETE_KYB' },
          traceId: 'trc_kyb',
        }), { status: 403, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        ok: true,
        data: {
          kybStatus: 'UNSUBMITTED',
          eligibility: { eligible: false, reasonCode: 'PLAN_ACTIVATION_REQUIRED' },
          capabilities: { canWithdrawReview: false, canSelfRevoke: false, nextSelfRevokeAllowedAt: null },
          verification: null,
        },
        traceId: 'trc_kyb',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });

    renderMerchantApp('/workbench', { tenant: unverifiedTenant });
    expect(screen.queryByText(/认证返积分|立返 50/)).toBeNull();
    cleanup();

    renderMerchantApp('/reach', { tenant: unverifiedTenant });
    fireEvent.click(await screen.findByRole('button', { name: '查看认证要求（外呼）' }));
    expect(await screen.findByRole('dialog', { name: '开通外呼需完成企业认证' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: '暂不开通' })).toBeTruthy();
    cleanup();

    renderMerchantApp('/reach', {
      user: { id: 'usr_mgr_02' as UserId, name: '周店长', role: 'store_manager' },
      tenant: unverifiedTenant,
    });
    fireEvent.click(await screen.findByRole('button', { name: '查看认证要求（外呼）' }));
    expect(await screen.findByText('仅企业主理人可办理认证，请联系主理人。')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '查看原件' })).toBeNull();
    expect(screen.getByRole('button', { name: '我知道了' })).toBeTruthy();
  });

  it('987 AC-07: 企业认证通过但无有效套餐时，两项能力均不可执行', async () => {
    const unverifiedTenant = {
      id: 'tn_unverified_01' as TenantId,
      name: '新注册餐饮',
      status: 'INACTIVE' as const,
      planCode: 'TRIAL' as const,
      planName: '体验版',
      creditBalance: 0,
      telecomBalanceMicros: 0,
      entitlementKeys: ['workbench', 'reach', 'dashboard'],
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      ok: true,
      data: { kybStatus: 'APPROVED' },
      traceId: 'trc_ok',
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    renderMerchantApp('/reach', { tenant: unverifiedTenant });
    expect(await screen.findByText('企业已认证')).toBeTruthy();
    expect(screen.getByText('外呼需要有效的付费套餐')).toBeTruthy();
    expect(screen.getByText('直播需要有效的付费套餐')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '已就绪' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('997 P0-2 & V-03: 真实 fetch 链路收到 401 AUTH_SESSION_EXPIRED 弹一次 Toast 并自动跳回 /login 且清理脏 X-Store-Id', async () => {
    globalThis.localStorage.setItem(MERCHANT_STORE_STORAGE_KEY, 'st_stale_other_tenant');
    const warnSpy = vi.spyOn(toast, 'warning').mockImplementation(() => '');

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: false,
          error: { code: 'AUTH_SESSION_EXPIRED', message: '登录状态已过期，请重新登录', action: 'REAUTH' },
          traceId: 'trc_test_1',
        }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      ),
    );

    render(
      <MemoryRouter initialEntries={['/workbench']}>
        <MerchantSessionProvider>
          <App />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '登录商家工作台' })).toBeTruthy();
    });
    expect(warnSpy).not.toHaveBeenCalled();

    // getMe 不应携带脏 X-Store-Id，且过期后应清除本地脏 storeId
    const [, init] = fetchSpy.mock.calls[0]!;
    expect(new Headers(init?.headers).get('X-Store-Id')).toBeNull();
    expect(globalThis.localStorage.getItem(MERCHANT_STORE_STORAGE_KEY)).toBeNull();
  });

  it('运行中 401 只 toast 登录失效并回到登录页', async () => {
    const warnSpy = vi.spyOn(toast, 'warning').mockImplementation(() => '');
    const mePayload = {
      ok: true,
      data: {
        user: {
          id: 'usr_owner_1',
          mobile: '138****8001',
          displayName: '林晚晴',
          role: 'tenant_owner',
          storeId: 'st_hq_01',
        },
        tenant: {
          id: 'tn_multi_01',
          name: '多门店品牌',
          industry: 'local_food',
          status: 'ACTIVE',
        },
        stores: [{ id: 'st_hq_01', name: '品牌总店', city: '上海', address: '', status: 'ACTIVE' }],
        currentStoreId: 'st_hq_01',
        permissions: ['workspace.chat', 'store.manage'],
      },
      traceId: 'trc_runtime_me',
    };

    let meCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/auth/me') && meCalls === 0) {
        meCalls += 1;
        return new Response(JSON.stringify(mePayload), {
          status: 200,
          headers: { 'content-type': 'application/json', 'x-merchant-context': 'test-context' },
        });
      }
      return new Response(
        JSON.stringify({
          ok: false,
          error: { code: 'AUTH_SESSION_EXPIRED', message: '登录状态已过期，请重新登录', action: 'REAUTH' },
          traceId: 'trc_runtime_401',
        }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      );
    });

    render(
      <MemoryRouter initialEntries={['/workbench']}>
        <MerchantSessionProvider>
          <App />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '登录商家工作台' })).toBeTruthy();
    });
    expect(warnSpy).toHaveBeenCalledWith('登录状态已过期，请重新登录', { id: 'merchant-session-expired' });
  });

  it('970: 401 提示后回到登录页，403 只进入无权限页', async () => {
    const warnSpy = vi.spyOn(toast, 'warning').mockImplementation(() => '');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: false,
          error: { code: 'AUTH_UNAUTHORIZED', message: '请先登录后再继续操作', action: 'REAUTH' },
          traceId: 'trc_unauth',
        }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      ),
    );

    render(
      <MemoryRouter initialEntries={['/workbench']}>
        <MerchantSessionProvider>
          <App />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '登录商家工作台' })).toBeTruthy();
    });
    expect(warnSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: '登录已失效' })).toBeNull();
    cleanup();

    warnSpy.mockClear();
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: false,
          error: { code: 'AUTH_FORBIDDEN', message: '当前账号无权执行此操作' },
          traceId: 'trc_forbidden',
        }),
        { status: 403, headers: { 'content-type': 'application/json' } },
      ),
    );

    render(
      <MemoryRouter initialEntries={['/workbench']}>
        <MerchantSessionProvider>
          <App />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '你暂时没有访问权限' })).toBeTruthy();
    });
    expect(screen.queryByRole('heading', { name: '登录商家工作台' })).toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('997 R-1: 真实 fetch 链路下多门店主理人切换分店后，refreshSession 不会弹回默认总店', async () => {
    const mePayload = {
      ok: true,
      data: {
        user: {
          id: 'usr_owner_1',
          mobile: '138****8001',
          displayName: '林晚晴',
          role: 'tenant_owner',
          storeId: 'st_hq_01',
        },
        tenant: {
          id: 'tn_multi_01',
          name: '多门店品牌',
          industry: 'local_food',
          status: 'ACTIVE',
        },
        stores: [
          { id: 'st_hq_01', name: '品牌总店', city: '上海', address: '', status: 'ACTIVE' },
          { id: 'st_branch_02', name: '徐汇分店', city: '上海', address: '', status: 'ACTIVE' },
        ],
        currentStoreId: 'st_hq_01',
        permissions: ['workspace.chat', 'store.manage'],
      },
      traceId: 'trc_r1',
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify(mePayload), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-merchant-context': 'test-context' },
      }),
    );

    render(
      <MemoryRouter initialEntries={['/workbench']}>
        <MerchantSessionProvider>
          <App />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getAllByText('品牌总店').length).toBeGreaterThanOrEqual(1);
    });

    fireEvent.click(screen.getByRole('button', { name: /切换门店，当前为 品牌总店/ }));
    fireEvent.click(screen.getByRole('button', { name: '徐汇分店' }));

    await waitFor(() => {
      const meCalls = fetchSpy.mock.calls.filter((call) => String(call[0]).includes('/auth/me'));
      expect(meCalls).toHaveLength(2);
      expect(screen.getAllByText('徐汇分店').length).toBeGreaterThanOrEqual(1);
    });
    expect(globalThis.sessionStorage.getItem(MERCHANT_STORE_STORAGE_KEY)).toBe('st_branch_02');
  });

  it('996 UI-04 & UI-05: 风控冻结租户顶部常驻浅红 TopBanner，公开页 /invite/:token 展示受邀信息与失效态', async () => {
    renderMerchantApp('/workbench', {
      tenant: {
        id: 'tn_frozen_01' as TenantId,
        name: '风控冻结测试企业',
        status: 'ACTIVE',
        isFrozen: true,
        frozenReason: '异常外呼核查',
        planCode: 'PRO',
        planName: '全域增长版',
        creditBalance: 0,
        telecomBalanceMicros: 0,
        entitlementKeys: ['workbench'],
      },
    });
    expect(screen.getByText(/当前企业账号已被平台风控冻结（原因：异常外呼核查）/)).toBeTruthy();
    cleanup();

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          data: {
            tenantName: '星光咖啡',
            storeName: '星光咖啡（总店）',
            role: 'store_operator',
            roleLabel: '门店运营',
            expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          },
          traceId: 'trc_inv_1',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    renderMerchantApp('/invite/valid-token-123', { status: 'unauthenticated', user: null, tenant: null });
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '受邀加入「星光咖啡」' })).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: '提交加入申请' })).toBeTruthy();
  });

  it('939 AC-03/AC-05: 零店引导使用语义链接；退出重试区分 AbortError 与网络/5xx 失败', async () => {
    render(
      <MemoryRouter initialEntries={['/workbench']}>
        <MerchantSessionProvider initialOverride={{ stores: [], currentStoreId: null }}>
          <ContextBoundary>
            <div>业务占位</div>
          </ContextBoundary>
        </MerchantSessionProvider>
      </MemoryRouter>,
    );
    expect(screen.getByText('暂无可用门店，请前往门店设置创建或恢复门店')).toBeTruthy();
    const storeLink = screen.getByRole('link', { name: '前往门店设置' });
    expect(storeLink.getAttribute('href')).toBe('/settings/stores');
    cleanup();

    const warnSpy = vi.spyOn(toast, 'warning').mockImplementation(() => '');
    const successSpy = vi.spyOn(toast, 'success').mockImplementation(() => '');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // 先建立一个待确认退出上下文
    globalThis.localStorage.setItem('ls.merchant.context', 'pending:ctx-logout-test');
    resetBrowserContextForTest();

    // 查询参数含 /public/ 不得被误判为公开路由豁免
    expect(() => bindRequest('/api/v1/merchant/foo?ref=/public/bar', new Headers())).toThrow();

    // AbortError 静默返回，不弹警告
    fetchSpy.mockRejectedValueOnce(new DOMException('aborted', 'AbortError'));
    await revokePending();
    expect(warnSpy).not.toHaveBeenCalled();

    // TimeoutError 视为可重试异常，弹出警告
    fetchSpy.mockRejectedValueOnce(new DOMException('timeout', 'TimeoutError'));
    await revokePending();
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // 500 给出明确可重试提示
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, error: { code: 'INTERNAL', message: 'server error' } }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await revokePending();
    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenLastCalledWith(
      '网络或服务异常，服务器退出尚未确认，请稍后重试',
      { id: 'merchant-logout-retry' },
    );

    // 401 视为服务端已无有效会话，完成退出并提示成功
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, error: { code: 'UNAUTHORIZED', message: 'expired' } }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await revokePending();
    expect(successSpy).toHaveBeenCalledWith('已退出登录');
  });
});
