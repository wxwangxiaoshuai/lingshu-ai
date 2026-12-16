import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TeamMemberDto } from '@lingshu/shared';
import { ReachEntryPage } from './ReachEntryPage';
import { TeamRoster } from './team-roster';

const getStatusMock = vi.fn();

vi.mock('../api/kyb-api', () => ({
  kybApi: {
    getStatus: () => getStatusMock(),
  },
}));

vi.mock('../session/merchant-session', () => ({
  useMerchantSession: () => ({
    openKybPrompt: vi.fn(),
    kybPromptOpen: false,
    subscriptionView: { subscription: { status: 'ACTIVE' }, enabledAgents: ['voice_outbound', 'live_host'] },
    tenant: { id: 'tn_test_1', isFrozen: false },
  }),
}));

afterEach(() => {
  cleanup();
  getStatusMock.mockReset();
});

describe('ReachEntryPage（P1-4 / AC-32 / C10）', () => {
  it('重新查询失败时保留上次认证结果并展示 C10 与重新查询入口', async () => {
    getStatusMock.mockResolvedValueOnce({ kybStatus: 'APPROVED' });
    render(<ReachEntryPage />);
    expect(await screen.findByText('企业已认证')).toBeTruthy();

    getStatusMock.mockRejectedValueOnce(new Error('network error'));
    fireEvent(document, new Event('visibilitychange'));

    expect(await screen.findByText('暂时无法确认认证结果。')).toBeTruthy();
    // 上次认证结果保留，未清空
    expect(screen.getByText('企业已认证')).toBeTruthy();
    const retryBtn = screen.getByRole('button', { name: '重新查询' });

    getStatusMock.mockResolvedValueOnce({ kybStatus: 'APPROVED' });
    fireEvent.click(retryBtn);
    await waitFor(() => {
      expect(screen.queryByText('暂时无法确认认证结果。')).toBeNull();
    });
  });
});

describe('TeamRoster（P1-4 / AC-33 / C11）', () => {
  const baseMember: TeamMemberDto = {
    id: 'usr_m1' as TeamMemberDto['id'],
    displayName: '张三',
    mobile: '138****0001',
    role: 'store_operator',
    roleLabel: '运营',
    status: 'ACTIVE',
    storeId: null,
    storeName: null,
    storeStatus: null,
    passwordNotice: 'FAILED',
    createdAt: '2026-12-01T00:00:00.000Z',
  };

  it('短信发送失败展示 C11 文案与再次重置按钮，停用成员不显示重置密码', () => {
    const disabledMember: TeamMemberDto = {
      ...baseMember,
      id: 'usr_m2' as TeamMemberDto['id'],
      displayName: '李四',
      status: 'DISABLED',
      passwordNotice: undefined,
    };
    render(
      <TeamRoster
        members={[baseMember, disabledMember]}
        requests={[]}
        multiStore={false}
        frozen={false}
        pendingCount={0}
        tab="members"
        onTab={vi.fn()}
        onInvite={vi.fn()}
        onAdd={vi.fn()}
        keyword=""
        onKeyword={vi.fn()}
        roleFilter="ALL"
        onRoleFilter={vi.fn()}
        statusFilter="ALL"
        onStatusFilter={vi.fn()}
        onClearFilters={vi.fn()}
        requestFilter="PENDING"
        onRequestFilter={vi.fn()}
        requestsLoading={false}
        onEdit={vi.fn()}
        onDisable={vi.fn()}
        onEnable={vi.fn()}
        onReset={vi.fn()}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        formatTime={(v) => v}
      />,
    );
    expect(screen.getByText('旧密码已失效，新密码短信未发出。')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: '再次重置' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '重置密码' })).toBeNull();
  });
});
