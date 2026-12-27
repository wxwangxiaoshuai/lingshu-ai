import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toast } from '@lingshu/ui';
import { ApiHttpError, mapErrorToVariant } from './api-client';
import { App } from './App';
import { AdminSessionProvider, type AdminSessionOverride } from './session/admin-session';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  globalThis.localStorage?.clear();
});

function renderAdminApp(initialPath: string, override: AdminSessionOverride = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialPath]}>
        <AdminSessionProvider initialOverride={override}>
          <App />
        </AdminSessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('@lingshu/web-admin 管理端 4 领域框架与 M1 无损迁移', () => {
  it('AC-02: / 自动跳至 /overview，左侧展示 4 领域轻分组共 16 个入口并渲染 4 格指标卡', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      mockJsonResponse({
        ok: true,
        data: {
          activeTenants: 42,
          grossMarginPct: null,
          onlineDesktopNodes: 3,
          offlineDesktopNodes: 2,
          complianceBlocksToday: null,
        },
      }),
    );

    renderAdminApp('/');

    const nav = screen.getByRole('navigation', { name: '管理端主导航' });
    expect(nav.querySelectorAll('a')).toHaveLength(16);
    expect(nav.textContent).toContain('成员管理');
    expect(nav.textContent).not.toContain('组织与成员');
    expect(nav.textContent).not.toContain('平台配置');
    expect(nav.textContent).not.toContain('权限与角色');
    expect(nav.textContent).not.toContain('通知与消息');
    expect(nav.textContent).not.toContain('门店与用户');
    expect(screen.getByText('租户与客户')).toBeTruthy();
    expect(screen.getByText('AI 能力与运行')).toBeTruthy();
    expect(screen.getByText('运营与风控')).toBeTruthy();
    expect(screen.getByText('系统配置')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText('42')).toBeTruthy();
    });
    // C-15 / Page 09：未接入 KPI 与待办一律显示「—」，严禁假数据
    const emDashes = screen.getAllByText('—');
    expect(emDashes.length).toBeGreaterThanOrEqual(5);
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByRole('link', { name: /桌面端离线/ }).getAttribute('href')).toBe('/desktop-nodes?status=offline');
    expect(screen.queryByText('68.5%')).toBeNull();
    expect(screen.queryByText(/暂无待处理/)).toBeNull();
    expect(screen.getAllByText(/尚未接入/).length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'Agent 观测与回放' })).toBeTruthy();

    // 打开管理员菜单应展示中文角色「平台管理员」，无裸枚举 platform_admin
    fireEvent.click(screen.getByRole('button', { name: /管理员菜单：/ }));
    expect(screen.getAllByText(/平台管理员/).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('platform_admin')).toBeNull();
  });

  it('AC-02: /tenants 渲染商家租户表格；/billing 回归 ComingSoonState 占位', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/tenants')) {
        return mockJsonResponse({
          ok: true,
          data: {
            items: [
              {
                id: 'tn_demo_01',
                name: '星辰美业连锁',
                industry: '美业',
                planCode: 'PRO',
                status: 'ACTIVE',
                creditBalance: 12800,
                telecomBalanceMicros: 368_500_000,
              },
            ],
            pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false },
          },
        });
      }
      return mockJsonResponse({ ok: false, error: { message: 'Not Found' } }, 404);
    });

    renderAdminApp('/tenants');
    await waitFor(() => {
      expect(screen.getByText('星辰美业连锁')).toBeTruthy();
      expect(screen.getByText('12,800 · ¥368.50')).toBeTruthy();
    });
    cleanup();

    renderAdminApp('/billing');
    expect(screen.getByRole('heading', { level: 1, name: '订阅与计费' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: '商品目录' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: '计量与计价规则' })).toBeTruthy();
  });

  it('P1-03 & AC-03: API 返回 500/401/403 时渲染对应 ErrorPage 且按钮语义与行为一致', async () => {
    // 500 失败后点击「重试」重新请求并恢复数据
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(mockJsonResponse({ ok: false, error: { message: '上游故障' } }, 500))
      .mockResolvedValueOnce(
        mockJsonResponse({
          ok: true,
          data: { activeTenants: 9, grossMarginPct: 70, onlineDesktopNodes: 3, complianceBlocksToday: 1 },
        }),
      )
      // 概览页另会请求「最新入驻商家」，与本用例关注的概览接口无关
      .mockResolvedValue(mockJsonResponse({ ok: true, data: { items: [], pagination: { page: 1, pageSize: 5, total: 0, totalPages: 0, hasMore: false } } }));

    renderAdminApp('/overview');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '暂时无法连接服务' })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => {
      expect(screen.getByText('9')).toBeTruthy();
    });
    const overviewCalls = fetchSpy.mock.calls.filter(([input]) => String(input).includes('/api/v1/admin/overview'));
    expect(overviewCalls).toHaveLength(2);
    cleanup();

    // 401 不再铺整页错误，提示一次并回到登录页
    const warnSpy = vi.spyOn(toast, 'warning').mockImplementation(() => '');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      mockJsonResponse({ ok: false, error: { message: '未登录' } }, 401),
    );
    renderAdminApp('/tenants');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '登录管理控制台' })).toBeTruthy();
    });
    expect(screen.queryByRole('heading', { name: '登录已失效' })).toBeNull();
    expect(screen.queryByText('当前管理员会话已失效或已在其他设备登录，请重新验证身份。')).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith('未登录', { id: 'admin-session-expired' });
    cleanup();

    // 403 不退出登录，只进入无权限页
    warnSpy.mockClear();
    const tenantsForbiddenFetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(mockJsonResponse({ ok: false, error: { code: 'AUTH_FORBIDDEN', message: '无权限' } }, 403));
    renderAdminApp('/tenants');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '你暂时没有访问权限' })).toBeTruthy();
    });
    expect(screen.queryByRole('heading', { name: '登录管理控制台' })).toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(tenantsForbiddenFetch).toHaveBeenCalledTimes(1);
  });

  it('AC-02 & AC-03 & P2-01: 未上线路由 ComingSoon、未知路由 404、未登录自动跳转登录页、加载骨架与错误归类', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/desktop/fleet-summary')) {
        return mockJsonResponse({
          ok: true,
          data: {
            activeCount: 0,
            onlineCount: 0,
            offlineCount: 0,
            pausedCount: 0,
            queuedTaskCount: 0,
            runningTaskCount: 0,
            loginExpiredSlotCount: 0,
            needHumanSlotCount: 0,
            appVersions: [],
          },
        });
      }
      return mockJsonResponse({
        ok: true,
        data: { items: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0, hasMore: false } },
      });
    });
    renderAdminApp('/desktop-nodes');
    expect(await screen.findByRole('heading', { name: '桌面端与节点' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '桌面端与节点即将上线' })).toBeNull();
    cleanup();
    vi.restoreAllMocks();

    renderAdminApp('/audit-logs');
    expect(await screen.findByRole('heading', { name: '审计日志' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '审计日志即将上线' })).toBeNull();
    cleanup();
    vi.restoreAllMocks();

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      mockJsonResponse({
        ok: true,
        data: { items: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0, hasMore: false } },
      }),
    );
    renderAdminApp('/system/members');
    expect(await screen.findByRole('heading', { name: '成员管理' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '成员管理即将上线' })).toBeNull();
    cleanup();
    vi.restoreAllMocks();

    renderAdminApp('/non-existent-admin-route');
    expect(screen.getByRole('heading', { name: '找不到这个页面' })).toBeTruthy();
    cleanup();

    renderAdminApp('/overview', { status: 'unauthenticated', user: null });
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '登录管理控制台' })).toBeTruthy();
    });
    expect(screen.queryByRole('navigation', { name: '管理端主导航' })).toBeNull();
    cleanup();

    renderAdminApp('/overview', { status: 'loading', user: null });
    expect(screen.getByRole('status', { name: '页面加载中' })).toBeTruthy();

    expect(mapErrorToVariant(new ApiHttpError(401, 'unauth'))).toBe('401');
    expect(mapErrorToVariant(new ApiHttpError(403, 'forbidden'))).toBe('403');
    expect(mapErrorToVariant(new ApiHttpError(404, 'missing'))).toBe('404');
    expect(mapErrorToVariant(new ApiHttpError(429, 'rate limit'))).toBe('429');
    expect(mapErrorToVariant(new ApiHttpError(500, 'server err'))).toBe('500');
    expect(mapErrorToVariant(new ApiHttpError('network', 'offline'))).toBe('network');
  });

  it('AC-04 & BR-01: /login 渲染独立 AuthLayout，不展示侧边栏与自助注册/找回入口，仅支持手机号+密码登录', () => {
    renderAdminApp('/login', { status: 'unauthenticated', user: null });
    expect(screen.getByRole('heading', { name: '登录管理控制台' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: '管理端主导航' })).toBeNull();
    expect(screen.queryByText(/注册/)).toBeNull();
    expect(screen.queryByText(/忘记密码/)).toBeNull();
    expect(screen.queryByText(/扫码/)).toBeNull();
    expect(screen.getByLabelText('管理员手机号')).toBeTruthy();
    expect(screen.getByLabelText('登录密码')).toBeTruthy();
    expect(screen.getByRole('button', { name: '登录管理控制台' })).toBeTruthy();
    expect(screen.queryByText('当前管理员会话已失效或已在其他设备登录，请重新验证身份。')).toBeNull();
    cleanup();

    renderAdminApp('/login?redirect=%2Foverview&reason=expired', { status: 'unauthenticated', user: null });
    expect(screen.getByRole('heading', { name: '登录管理控制台' })).toBeTruthy();
    expect(screen.queryByText('当前管理员会话已失效或已在其他设备登录，请重新验证身份。')).toBeNull();
    expect(screen.getByRole('button', { name: '登录管理控制台' })).toBeTruthy();
  });

  it('997 AC-08 & UI-05: /tenants 列表支持「强制下线」二次确认 Modal 并调用租户强踢接口', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/auth/tenants/tn_kick_01/kick') && init?.method === 'POST') {
        return mockJsonResponse({
          ok: true,
          data: { tenantId: 'tn_kick_01', revokedUsers: 2, revokedSessions: 3 },
        });
      }
      if (url.includes('/api/v1/admin/tenants')) {
        return mockJsonResponse({
          ok: true,
          data: {
            items: [
              {
                id: 'tn_kick_01',
                name: '待强踢餐饮企业',
                industry: '本地餐饮',
                planCode: 'TRIAL',
                status: 'INACTIVE',
                creditBalance: 0,
                telecomBalanceMicros: 0,
              },
            ],
            pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false },
          },
        });
      }
      return mockJsonResponse({ ok: false, error: { message: 'Not Found' } }, 404);
    });

    renderAdminApp('/tenants');
    await waitFor(() => {
      expect(screen.getByText('待强踢餐饮企业')).toBeTruthy();
    });

    fireEvent.pointerDown(screen.getByRole('button', { name: '更多操作：待强踢餐饮企业' }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(screen.getByRole('menuitem', { name: '强制下线' }));
    expect(screen.getByText('确认强制下线该租户？')).toBeTruthy();
    expect(screen.getByText(/租户「待强踢餐饮企业」下所有账号的活跃会话将立即失效/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '确认强制下线' }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/v1/admin/auth/tenants/tn_kick_01/kick',
        expect.objectContaining({ method: 'POST' }),
      );
    });
  });

  it('996 AC-08 & AC-09: /tenants 支持打开详情弹窗并执行风控冻结弹窗提交', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/tenants/tn_gov_01/freeze') && init?.method === 'POST') {
        return mockJsonResponse({
          ok: true,
          data: {
            tenantId: 'tn_gov_01',
            status: 'ACTIVE',
            isFrozen: true,
            frozenAt: new Date().toISOString(),
            frozenReason: '违规外呼投诉',
            revokedUsers: 2,
            revokedSessions: 2,
          },
        });
      }
      if (url.endsWith('/api/v1/admin/tenants/tn_gov_01')) {
        return mockJsonResponse({
          ok: true,
          data: {
            tenant: {
              id: 'tn_gov_01',
              name: '清风茶社',
              industry: '本地餐饮',
              industryCode: 'local_food',
              status: 'ACTIVE',
              isFrozen: false,
              frozenAt: null,
              frozenReason: null,
              createdAt: new Date().toISOString(),
            },
            quota: { planCode: 'PRO', planName: '全能增长小队', maxDesktopNodes: 20, maxSocialAccounts: 100 },
            usage: { activeStoreCount: 1, totalStoreCount: 1, activeSubAccountCount: 0, totalMemberCount: 1 },
            balances: { creditPoints: 5000, telecomMicros: 10_000_000 },
            stores: [{ id: 'st_1', name: '清风茶社（总店）', city: '杭州', address: '', status: 'ACTIVE', createdAt: new Date().toISOString() }],
            members: [{ id: 'usr_1', displayName: '吴老板', mobile: '138****0001', role: 'tenant_owner', roleLabel: '企业主理人', storeId: 'st_1', storeName: '全部门店', status: 'ACTIVE', createdAt: new Date().toISOString() }],
          },
        });
      }
      if (url.includes('/api/v1/admin/tenants')) {
        return mockJsonResponse({
          ok: true,
          data: {
            items: [
              {
                id: 'tn_gov_01',
                name: '清风茶社',
                industry: '本地餐饮',
                ownerMobile: '138****0001',
                planCode: 'PRO',
                status: 'ACTIVE',
                isFrozen: false,
                storeCount: 1,
                memberCount: 1,
                creditBalance: 5000,
                telecomBalanceMicros: 10_000_000,
              },
            ],
            pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false },
          },
        });
      }
      return mockJsonResponse({ ok: false, error: { message: 'Not Found' } }, 404);
    });

    renderAdminApp('/tenants');
    await waitFor(() => {
      expect(screen.getByText('清风茶社')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '详情' }));
    expect(await screen.findByText(/团队共 1 人/)).toBeTruthy();
    expect(screen.getByText('启用子账号').parentElement?.textContent).toBe('启用子账号0');
    expect(screen.queryByText('0 / 200')).toBeNull();
    fireEvent.mouseDown(screen.getByRole('tab', { name: '门店与成员' }));
    expect(screen.getByText(/清风茶社（总店）/)).toBeTruthy();
    expect(screen.getByText('吴老板')).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: '概览' }));

    fireEvent.click(screen.getByRole('button', { name: '风控冻结' }));
    fireEvent.change(screen.getByLabelText('冻结原因（必填，2~200 字）'), {
      target: { value: '违规外呼投诉' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认冻结' }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/v1/admin/tenants/tn_gov_01/freeze',
        expect.objectContaining({ method: 'POST' }),
      );
    });
  });

  it('首次打开未登录时回到登录页，不提示会话失效', async () => {
    const warnSpy = vi.spyOn(toast, 'warning').mockImplementation(() => '');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      mockJsonResponse(
        {
          ok: false,
          error: { code: 'AUTH_SESSION_EXPIRED', message: '登录状态已过期，请重新登录' },
        },
        401,
      ),
    );

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/tenants']}>
          <AdminSessionProvider>
            <App />
          </AdminSessionProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '登录管理控制台' })).toBeTruthy();
    });
    expect(screen.queryByText('当前管理员会话已失效或已在其他设备登录，请重新验证身份。')).toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('运行中 401 只 toast 登录失效并回到登录页，登录页不再展示失效提示', async () => {
    const warnSpy = vi.spyOn(toast, 'warning').mockImplementation(() => '');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      mockJsonResponse(
        {
          ok: false,
          error: { code: 'AUTH_SESSION_EXPIRED', message: '登录状态已过期，请重新登录' },
        },
        401,
      ),
    );

    renderAdminApp('/tenants');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '登录管理控制台' })).toBeTruthy();
    });
    expect(warnSpy).toHaveBeenCalledWith('登录状态已过期，请重新登录', { id: 'admin-session-expired' });
    expect(screen.queryByText('当前管理员会话已失效或已在其他设备登录，请重新验证身份。')).toBeNull();
  });
});
