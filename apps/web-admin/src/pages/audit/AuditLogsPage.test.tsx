import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditLogDetailDto, AuditLogListItemDto } from '@lingshu/shared';
import { AdminSessionProvider, type AdminSessionOverride } from '../../session/admin-session';
import { App } from '../../App';
import { AuditLogsPage } from './AuditLogsPage';

const { listMock, getDetailMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  getDetailMock: vi.fn(),
}));

vi.mock('../../api/audit-logs-api', () => ({
  adminAuditApi: {
    list: listMock,
    getDetail: getDetailMock,
  },
}));

const ITEM: AuditLogListItemDto = {
  id: 'aud_demo_1',
  createdAt: '2026-12-26T04:00:00.000Z',
  action: 'tenant.freeze',
  actionLabel: '冻结商家',
  actor: { name: '平台管理员', id: 'usr_admin' },
  tenant: { name: '江南茶铺', id: 'tn_demo' },
  target: { name: '江南茶铺', id: 'tn_demo' },
};

const DETAIL: AuditLogDetailDto = {
  ...ITEM,
  traceId: 'trc_demo_1',
  clientIp: null,
  summary: '平台管理员对江南茶铺的江南茶铺执行了冻结商家。原因：投诉核查',
  changes: [{ label: '冻结状态', before: 'false', after: 'true' }],
  raw: { before: { isFrozen: false }, after: { isFrozen: true, reason: '投诉核查' } },
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AdminSessionProvider initialOverride={{}}>
          <AuditLogsPage />
        </AdminSessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function renderApp(override: AdminSessionOverride = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/audit-logs']}>
        <AdminSessionProvider initialOverride={override}>
          <App />
        </AdminSessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AuditLogsPage', () => {
  it('默认列表展示可读名称，详情为居中弹窗且原始记录默认收起', async () => {
    listMock.mockResolvedValue({
      items: [ITEM],
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false },
      hasAny: true,
    });
    getDetailMock.mockResolvedValue(DETAIL);
    renderPage();
    expect(await screen.findByRole('heading', { name: '审计日志' })).toBeTruthy();
    expect(screen.getByPlaceholderText('搜索商家、操作人、对象或追踪号')).toBeTruthy();
    expect((await screen.findAllByText('江南茶铺')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /导出/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
    expect(await screen.findByText('未记录')).toBeTruthy();
    expect(screen.getByText('冻结状态')).toBeTruthy();
    expect(screen.getByText('原始记录')).toBeTruthy();
    expect(screen.queryByText(/"isFrozen": true/)).toBeNull();
  });

  it('筛选无结果可清除，加载失败可重试', async () => {
    listMock.mockResolvedValueOnce({
      items: [],
      pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0, hasMore: false },
      hasAny: true,
    });
    renderPage();
    expect(await screen.findByText('没有符合条件的记录')).toBeTruthy();
    cleanup();

    listMock.mockRejectedValueOnce(new Error('boom')).mockResolvedValue({
      items: [ITEM],
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false },
      hasAny: true,
    });
    renderPage();
    expect(await screen.findByText('审计记录加载失败，请重试。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => {
      expect(screen.getAllByText('江南茶铺').length).toBeGreaterThan(0);
    });
  });

  it('缺少 admin.audit.read 时进入无权限页且不渲染审计内容', async () => {
    renderApp({ permissions: ['admin.overview.read'] });
    expect(await screen.findByRole('heading', { name: '你暂时没有访问权限' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '审计日志' })).toBeNull();
    expect(listMock).not.toHaveBeenCalled();
  });
});
