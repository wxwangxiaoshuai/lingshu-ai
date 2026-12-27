import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdminMemberListItemDto, UserId } from '@lingshu/shared';
import { AdminSessionProvider } from '../../session/admin-session';
import { AdminMembersPage } from './AdminMembersPage';

const { listMock, createMock, disableMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  createMock: vi.fn(),
  disableMock: vi.fn(),
}));

vi.mock('../../api/admin-members-api', () => ({
  adminMembersApi: {
    list: listMock,
    create: createMock,
    disable: disableMock,
    enable: vi.fn(),
    resetPassword: vi.fn(),
    kick: vi.fn(),
  },
}));

const SELF: AdminMemberListItemDto = {
  id: 'usr_admin_self' as UserId,
  displayName: '值班管理员',
  mobileMasked: '139****0001',
  status: 'ACTIVE',
  statusLabel: '正常',
  createdAt: '2026-12-01T02:00:00.000Z',
  isSelf: true,
};

const OTHER: AdminMemberListItemDto = {
  id: 'usr_admin_other' as UserId,
  displayName: '运营同事',
  mobileMasked: '138****8002',
  status: 'ACTIVE',
  statusLabel: '正常',
  createdAt: '2026-12-02T02:00:00.000Z',
  isSelf: false,
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AdminSessionProvider initialOverride={{ user: { id: 'usr_admin_self' as UserId, name: '值班管理员', role: 'platform_admin' } }}>
          <AdminMembersPage />
        </AdminSessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AdminMembersPage', () => {
  it('展示可读成员行，当前账号不提供停用入口', async () => {
    listMock.mockResolvedValue({
      items: [SELF, OTHER],
      pagination: { page: 1, pageSize: 20, total: 2, totalPages: 1, hasMore: false },
    });
    renderPage();
    expect(await screen.findByRole('heading', { name: '成员管理' })).toBeTruthy();
    expect(await screen.findByText('运营同事')).toBeTruthy();
    expect(screen.getByText('138****8002')).toBeTruthy();
    expect(screen.getByText('当前账号')).toBeTruthy();
    expect(screen.queryByText('13800138002')).toBeNull();
    fireEvent.pointerDown(screen.getByRole('button', { name: '更多操作：运营同事' }), {
      button: 0,
      ctrlKey: false,
    });
    expect(await screen.findByRole('menuitem', { name: '停用' })).toBeTruthy();
  });

  it('空列表给出添加引导', async () => {
    listMock.mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0, hasMore: false },
    });
    renderPage();
    expect(await screen.findByText('还没有其他成员')).toBeTruthy();
    expect(screen.getByRole('button', { name: '添加成员' })).toBeTruthy();
  });

  it('添加成员后只展示一次初始密码', async () => {
    listMock.mockResolvedValue({
      items: [SELF],
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false },
    });
    createMock.mockResolvedValue({
      member: OTHER,
      initialPassword: 'Ab3defGh9k',
    });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '添加成员' }));
    fireEvent.change(screen.getByLabelText('姓名'), { target: { value: '运营同事' } });
    fireEvent.change(screen.getByLabelText('登录手机号'), { target: { value: '13800138002' } });
    fireEvent.click(screen.getByRole('button', { name: '确认添加' }));
    await waitFor(() => expect(createMock).toHaveBeenCalled());
    expect(await screen.findByText('Ab3defGh9k')).toBeTruthy();
  });
});
