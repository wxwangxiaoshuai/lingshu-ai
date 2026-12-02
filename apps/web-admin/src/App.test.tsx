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
  it('AC-02: / 自动跳至 /overview，左侧展示 4 领域轻分组共 18 个入口并渲染 4 格指标卡', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      mockJsonResponse({
        ok: true,
        data: {
          activeTenants: 42,
          grossMarginPct: 68.5,
          onlineDesktopNodes: 19,
          complianceBlocksToday: 7,
        },
      }),
    );

    renderAdminApp('/');

    const nav = screen.getByRole('navigation', { name: '管理端主导航' });
    expect(nav.querySelectorAll('a')).toHaveLength(18);
    expect(screen.getByText('租户与客户')).toBeTruthy();
    expect(screen.getByText('AI 能力与运行')).toBeTruthy();
    expect(screen.getByText('运营与风控')).toBeTruthy();
    expect(screen.getByText('系统配置')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText('42')).toBeTruthy();
      expect(screen.getByText('68.5%')).toBeTruthy();
      expect(screen.getByText('19')).toBeTruthy();
      expect(screen.getByText('7')).toBeTruthy();
    });
  });

  it('AC-02: /tenants 渲染商家租户表格；/billing 渲染计价倍率并支持 +1 点热调 PATCH', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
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
                planCode: 'GROWTH',
                status: 'ACTIVE',
                creditBalance: 12800,
                telecomBalanceMicros: 368_500_000,
              },
            ],
            pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false },
          },
        });
      }
      if (url.includes('/api/v1/admin/pricing/rate-cards/llm.tokens') && init?.method === 'PATCH') {
        return mockJsonResponse({
          ok: true,
          data: {
            meterKey: 'llm.tokens',
            displayName: '大模型推理',
            unitName: '千 Token',
            pointsPerUnit: 11,
            markupBps: 15000,
          },
        });
      }
      if (url.includes('/api/v1/admin/pricing/rate-cards')) {
        return mockJsonResponse({
          ok: true,
          data: [
            {
              meterKey: 'llm.tokens',
              displayName: '大模型推理',
              unitName: '千 Token',
              pointsPerUnit: 10,
              markupBps: 15000,
            },
          ],
        });
      }
      return mockJsonResponse({ ok: false, error: { message: 'Not Found' } }, 404);
    });

    renderAdminApp('/tenants');
    await waitFor(() => {
      expect(screen.getByText('星辰美业连锁')).toBeTruthy();
      expect(screen.getByText('12,800 点')).toBeTruthy();
      expect(screen.getByText('¥368.50')).toBeTruthy();
    });
    cleanup();

    renderAdminApp('/billing');
    await waitFor(() => {
      expect(screen.getByText('大模型推理')).toBeTruthy();
      expect(screen.getByText('10 点 / 千 Token')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '+1 点热调' }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/v1/admin/pricing/rate-cards/llm.tokens',
        expect.objectContaining({ method: 'PATCH' }),
      );
    });
  });

  it('P1-03 & AC-03: API 返回 500/401/403 时渲染对应 ErrorPage 且按钮语义与行为一致', async () => {
    // 500 失败后点击「重新加载」重新请求并恢复数据
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(mockJsonResponse({ ok: false, error: { message: '上游故障' } }, 500))
      .mockResolvedValueOnce(
        mockJsonResponse({
          ok: true,
          data: { activeTenants: 9, grossMarginPct: 70, onlineDesktopNodes: 3, complianceBlocksToday: 1 },
        }),
      );

    renderAdminApp('/overview');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '500 服务器内部错误' })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    await waitFor(() => {
      expect(screen.getByText('9')).toBeTruthy();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    cleanup();

    // 401 失败点击「立即登录」跳 /login
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      mockJsonResponse({ ok: false, error: { message: '未登录' } }, 401),
    );
    renderAdminApp('/tenants');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '401 未登录' })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: '立即登录' }));
    expect(screen.getByRole('heading', { name: '登录灵枢 AI 管理控制台' })).toBeTruthy();
    cleanup();

    // 403 失败点击「申请权限」弹 Toast（不误触发 refetch）
    const toastSpy = vi.spyOn(toast, 'info').mockImplementation(() => '');
    const billingFetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(mockJsonResponse({ ok: false, error: { message: '无权限' } }, 403));
    renderAdminApp('/billing');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '403 无访问权限' })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: '申请权限' }));
    expect(toastSpy).toHaveBeenCalledWith('请联系平台超级管理员开通权限');
    expect(billingFetch).toHaveBeenCalledTimes(1);
  });

  it('AC-02 & AC-03 & P2-01: 未上线路由 ComingSoon、未知路由 404、未登录自动跳转登录页、加载骨架与错误归类', async () => {
    renderAdminApp('/sessions');
    expect(screen.getByRole('heading', { level: 2, name: '会话回放 (Session)即将上线' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '返回系统概览' })).toBeTruthy();
    cleanup();

    renderAdminApp('/non-existent-admin-route');
    expect(screen.getByRole('heading', { name: '404 页面未找到' })).toBeTruthy();
    cleanup();

    renderAdminApp('/overview', { status: 'unauthenticated', user: null });
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '登录灵枢 AI 管理控制台' })).toBeTruthy();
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
    expect(screen.getByRole('heading', { name: '登录灵枢 AI 管理控制台' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: '管理端主导航' })).toBeNull();
    expect(screen.queryByText(/注册/)).toBeNull();
    expect(screen.queryByText(/忘记密码/)).toBeNull();
    expect(screen.getByLabelText('管理员手机号')).toBeTruthy();
    expect(screen.getByLabelText('登录密码')).toBeTruthy();
    expect(screen.getByRole('button', { name: '登录管理控制台' })).toBeTruthy();
  });

  it('997 AC-08 & UI-05: /tenants 列表支持「强制下线」二次确认 Modal 并调用租户强踢接口', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/tenants/tn_kick_01/kick') && init?.method === 'POST') {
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
                planCode: 'KYB_TRIAL',
                status: 'UNVERIFIED',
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

    fireEvent.click(screen.getByRole('button', { name: '更多操作：待强踢餐饮企业' }));
    fireEvent.click(screen.getByRole('button', { name: '强制下线' }));
    expect(screen.getByText('确认强制下线该租户？')).toBeTruthy();
    expect(screen.getByText(/租户「待强踢餐饮企业」下所有账号的活跃会话将立即失效/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '确认强制下线' }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/v1/admin/tenants/tn_kick_01/kick',
        expect.objectContaining({ method: 'POST' }),
      );
    });
  });

  it('996 AC-08 & AC-09: /tenants 支持打开详情抽屉并执行风控冻结弹窗提交', async () => {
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
            quota: { planCode: 'GROWTH', planName: '全域增长版', maxStores: 3, maxSubAccounts: 10, maxDesktopNodes: 2, maxSocialAccounts: 15 },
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
                planCode: 'GROWTH',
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
    await waitFor(() => {
      expect(screen.getByText('清风茶社（总店）')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '冻结租户' }));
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

  it('997 P0-2 & V-03: 管理端真实 fetch 收到 401 AUTH_SESSION_EXPIRED 弹一次 Toast 并自动跳回 /login', async () => {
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
      expect(screen.getByRole('heading', { name: '登录灵枢 AI 管理控制台' })).toBeTruthy();
    });
    expect(warnSpy).toHaveBeenCalledWith('登录状态已过期，请重新登录', { id: 'admin-session-expired' });
  });
});
