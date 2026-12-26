import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdminDesktopDeviceDetailDto, AdminDesktopDeviceListItemDto, AdminDesktopFleetSummaryDto } from '@lingshu/shared';
import { AdminSessionProvider, type AdminSessionOverride } from '../../session/admin-session';
import { DesktopNodesPage } from './DesktopNodesPage';

const { getFleetSummaryMock, listDevicesMock, getDeviceDetailMock, forceUnbindMock } = vi.hoisted(() => ({
  getFleetSummaryMock: vi.fn(),
  listDevicesMock: vi.fn(),
  getDeviceDetailMock: vi.fn(),
  forceUnbindMock: vi.fn(),
}));

vi.mock('../../api/desktop-nodes-api', () => ({
  adminDesktopApi: {
    getFleetSummary: getFleetSummaryMock,
    listDevices: listDevicesMock,
    getDeviceDetail: getDeviceDetailMock,
    forceUnbind: forceUnbindMock,
  },
}));

const FLEET: AdminDesktopFleetSummaryDto = {
  activeCount: 2,
  onlineCount: 1,
  offlineCount: 1,
  pausedCount: 1,
  queuedTaskCount: 1,
  runningTaskCount: 1,
  loginExpiredSlotCount: 1,
  needHumanSlotCount: 1,
  appVersions: ['0.1.0'],
};

const DEVICE: AdminDesktopDeviceListItemDto = {
  id: 'ddev_demo_1',
  deviceName: '前台电脑',
  tenantId: 'tn_demo',
  tenantName: '青禾便利店',
  storeId: null,
  storeName: null,
  platform: 'macos',
  osVersion: '15.2',
  appVersion: '0.1.0',
  status: 'ACTIVE',
  online: true,
  paused: true,
  lastSeenAt: '2026-12-26T10:00:00.000Z',
  slotCount: 1,
  unhealthySlotCount: 1,
};

const DETAIL: AdminDesktopDeviceDetailDto = {
  ...DEVICE,
  slots: [
    {
      id: 'dslot_1',
      platform: 'zhihu',
      platformLabel: '知乎',
      accountLabel: '主号',
      purpose: 'CONTENT_PUBLISH',
      purposeLabel: '内容发布',
      health: 'LOGIN_EXPIRED',
      healthLabel: '待登录',
      storeName: null,
    },
  ],
  recentExecutions: [
    {
      id: 'dexec_1',
      taskTitle: '发布图文',
      actionLabel: '知乎图文',
      status: 'FAILED',
      statusLabel: '失败',
      errorMessage: '登录已过期',
      createdAt: '2026-12-26T10:00:00.000Z',
      finishedAt: '2026-12-26T10:01:00.000Z',
    },
  ],
};

function renderPage(path = '/desktop-nodes', override: AdminSessionOverride = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <AdminSessionProvider initialOverride={override}>
          <DesktopNodesPage />
        </AdminSessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('DesktopNodesPage', () => {
  it('展示健康大盘与可读设备行，暂停与在线可同时出现', async () => {
    getFleetSummaryMock.mockResolvedValue(FLEET);
    listDevicesMock.mockResolvedValue({ items: [DEVICE], pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false } });
    renderPage();
    expect(await screen.findByRole('heading', { name: '桌面端与节点' })).toBeTruthy();
    expect(await screen.findByText('前台电脑')).toBeTruthy();
    expect(screen.getByText('在役电脑')).toBeTruthy();
    expect(screen.getByText(/青禾便利店/)).toBeTruthy();
    expect(screen.getByText('ddev_demo_1')).toBeTruthy();
    expect(screen.getByText('未指定门店')).toBeTruthy();
    expect(screen.getAllByText('在线').length).toBeGreaterThan(0);
    expect(screen.getAllByText('已暂停').length).toBeGreaterThan(0);
  });

  it('全网无在役电脑时展示空态', async () => {
    getFleetSummaryMock.mockResolvedValue({ ...FLEET, activeCount: 0, onlineCount: 0, offlineCount: 0, pausedCount: 0 });
    listDevicesMock.mockResolvedValue({ items: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0, hasMore: false } });
    renderPage();
    expect(await screen.findByText('还没有在役电脑')).toBeTruthy();
    expect(screen.getByText('商家完成配对后，电脑会出现在这里。')).toBeTruthy();
  });

  it('只读权限隐藏紧急解绑', async () => {
    getFleetSummaryMock.mockResolvedValue(FLEET);
    listDevicesMock.mockResolvedValue({ items: [DEVICE], pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false } });
    getDeviceDetailMock.mockResolvedValue(DETAIL);
    renderPage('/desktop-nodes', { permissions: ['admin.overview.read'] });
    fireEvent.click(await screen.findByRole('button', { name: '查看详情' }));
    expect(await screen.findByText('登录已过期')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '紧急解绑' })).toBeNull();
  });

  it('加载失败可重试', async () => {
    getFleetSummaryMock.mockRejectedValueOnce(new Error('boom')).mockResolvedValue(FLEET);
    listDevicesMock.mockRejectedValueOnce(new Error('boom')).mockResolvedValue({
      items: [DEVICE],
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false },
    });
    renderPage();
    expect(await screen.findByText('桌面执行端状态加载失败，请重试。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => {
      expect(screen.getByText('前台电脑')).toBeTruthy();
    });
  });
});
