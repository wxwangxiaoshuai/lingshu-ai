import type { HitlApprovalViewDto, SessionId, StoreId, UserId } from '@lingshu/shared';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { merchantAgentApi } from '../../api/agent-api';
import { MerchantSessionProvider } from '../../session/merchant-session';
import { ApprovalsPage } from './ApprovalsPage';

function makeMockApproval(overrides: Partial<HitlApprovalViewDto> = {}): HitlApprovalViewDto {
  return {
    id: 'hitl_01',
    tenantId: 'tn_01',
    storeId: 'st_01',
    sessionId: 'sess_01',
    workbenchSessionId: 'sess_01' as SessionId,
    runId: 'run_01',
    agentCode: 'orchestrator',
    traceId: 'tc_01',
    level: 'L2_INLINE_CONFIRM',
    actionType: 'content.publish',
    title: '发布小红书种草笔记',
    summary: '确认发布至官方账号',
    payloadJson: {},
    requiredPermission: 'content.publish',
    status: 'PENDING',
    requestedBy: 'usr_op',
    decidedBy: null,
    decisionReason: null,
    editedPayloadJson: null,
    editDiff: null,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    decidedAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    requestedByName: '李运营',
    decidedByName: null,
    storeName: '静安旗舰店',
    agentName: 'AI 经营总管家',
    actionLabel: '对外发布内容',
    authScope: 'TENANT',
    estimatedCreditPoints: 80,
    editableFields: [],
    canDecide: true,
    ...overrides,
  };
}

describe('ApprovalsPage 角色分流与可读名称投影', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('老板角色展示三 Tab（待我审批 / 全部记录 / 自动授权规则）并以可读名称展示列表', async () => {
    vi.spyOn(merchantAgentApi, 'listApprovals').mockResolvedValue({
      items: [makeMockApproval()],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    render(
      <MemoryRouter>
        <MerchantSessionProvider
          initialOverride={{
            user: { id: 'usr_owner' as UserId, name: '王总', role: 'tenant_owner' },
            stores: [{ id: 'st_01' as StoreId, name: '静安旗舰店' }],
            pendingApprovalCount: 3,
          }}
        >
          <ApprovalsPage />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    expect(screen.getByText('待我审批（3）')).toBeTruthy();
    expect(screen.getByText('全部记录')).toBeTruthy();
    expect(screen.getByText('自动授权规则')).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText('发布小红书种草笔记')).toBeTruthy();
    });
    expect(screen.getByText(/李运营/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '立即审批' })).toBeTruthy();
  });

  it('门店执行专员仅展示「我发起的审批」只读视图，无自动授权规则 Tab 且按钮为查看详情', async () => {
    vi.spyOn(merchantAgentApi, 'listApprovals').mockResolvedValue({
      items: [makeMockApproval({ canDecide: false, cannotDecideReason: '当前账号角色无权审批该操作' })],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    render(
      <MemoryRouter>
        <MerchantSessionProvider
          initialOverride={{
            user: { id: 'usr_op' as UserId, name: '李运营', role: 'store_operator' },
            stores: [{ id: 'st_01' as StoreId, name: '静安旗舰店' }],
            pendingApprovalCount: 0,
          }}
        >
          <ApprovalsPage />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    expect(screen.getByText('我发起的审批')).toBeTruthy();
    expect(screen.queryByText('自动授权规则')).toBeNull();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '查看详情' })).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: '立即审批' })).toBeNull();
  });

  it('P0-2：连续审批 2 条待审单自动切换下一条时不串扰 localResolved 状态', async () => {
    const a1 = makeMockApproval({ id: 'hitl_01', title: '第一条待审：发布笔记' });
    const a2 = makeMockApproval({ id: 'hitl_02', title: '第二条待审：外发优惠券' });
    vi.spyOn(merchantAgentApi, 'listApprovals')
      .mockResolvedValueOnce({ items: [a1, a2], total: 2, page: 1, pageSize: 20 })
      .mockResolvedValueOnce({ items: [a2], total: 1, page: 1, pageSize: 20 })
      .mockResolvedValueOnce({ items: [], total: 0, page: 1, pageSize: 20 });

    const decideSpy = vi.spyOn(merchantAgentApi, 'decideApproval').mockResolvedValue({
      approval: { ...a1, status: 'APPROVED' },
      signalApplied: true,
    });

    render(
      <MemoryRouter>
        <MerchantSessionProvider
          initialOverride={{
            user: { id: 'usr_owner' as UserId, name: '王总', role: 'tenant_owner' },
            stores: [{ id: 'st_01' as StoreId, name: '静安旗舰店' }],
            pendingApprovalCount: 2,
          }}
        >
          <ApprovalsPage />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    const approveBtns = await screen.findAllByRole('button', { name: '立即审批' });
    fireEvent.click(approveBtns[0]!);

    const confirm1 = await screen.findByRole('button', { name: '确认通过' });
    fireEvent.click(confirm1);

    await waitFor(() => {
      expect(decideSpy).toHaveBeenCalledTimes(1);
      expect(decideSpy.mock.calls[0]?.[0]).toBe('hitl_01');
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '确认通过' })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: '确认通过' }));

    await waitFor(() => {
      expect(decideSpy).toHaveBeenCalledTimes(2);
      expect(decideSpy.mock.calls[1]?.[0]).toBe('hitl_02');
    });
  });

  it('自动授权规则加载失败后可以重新加载', async () => {
    vi.spyOn(merchantAgentApi, 'listApprovals').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });
    const trust = vi.spyOn(merchantAgentApi, 'listProgressiveTrust')
      .mockRejectedValueOnce(new Error('网络中断'))
      .mockResolvedValueOnce({ items: [] });

    render(
      <MemoryRouter>
        <MerchantSessionProvider
          initialOverride={{
            user: { id: 'usr_owner' as UserId, name: '王总', role: 'tenant_owner' },
            stores: [{ id: 'st_01' as StoreId, name: '静安旗舰店' }],
            pendingApprovalCount: 0,
          }}
        >
          <ApprovalsPage />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    fireEvent.mouseDown(screen.getByRole('tab', { name: '自动授权规则' }), { button: 0 });
    const retry = await screen.findByRole('button', { name: '重新加载' });
    expect(screen.getByRole('heading', { name: '网络中断' })).toBeTruthy();
    fireEvent.click(retry);

    await waitFor(() => {
      expect(trust).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '暂无自动授权记录' })).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: '重新加载' })).toBeNull();
  });

  it('AC-04：workbenchSessionId 为空时隐藏「前往原会话」，成员可在弹窗内直接拍板', async () => {
    const orphanApproval = makeMockApproval({
      id: 'hitl_orphan',
      sessionId: 'sess_bg_child',
      workbenchSessionId: null,
      title: '后台值守企微自动外发确认',
    });
    vi.spyOn(merchantAgentApi, 'listApprovals')
      .mockResolvedValueOnce({ items: [orphanApproval], total: 1, page: 1, pageSize: 20 })
      .mockResolvedValueOnce({ items: [], total: 0, page: 1, pageSize: 20 });
    const decideSpy = vi.spyOn(merchantAgentApi, 'decideApproval').mockResolvedValue({
      approval: { ...orphanApproval, status: 'APPROVED' },
      signalApplied: true,
    });

    render(
      <MemoryRouter>
        <MerchantSessionProvider
          initialOverride={{
            user: { id: 'usr_owner' as UserId, name: '王总', role: 'tenant_owner' },
            stores: [{ id: 'st_01' as StoreId, name: '静安旗舰店' }],
            pendingApprovalCount: 1,
          }}
        >
          <ApprovalsPage />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: '立即审批' }));
    expect(await screen.findByRole('button', { name: '确认通过' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '前往原会话' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '确认通过' }));
    await waitFor(() => {
      expect(decideSpy).toHaveBeenCalledWith('hitl_orphan', expect.objectContaining({ decision: 'APPROVED' }));
    });
  });
});
