import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BusinessProfileUpdateCard,
  HitlApprovalCard,
  LiquidActionProvider,
  PersonalMemoryNoticeBar,
  SystemOpConfirmCard,
  type LiquidActionHostAdapter,
} from '../index.js';

afterEach(() => {
  cleanup();
});

function createMockHost(overrides?: Partial<LiquidActionHostAdapter>): LiquidActionHostAdapter {
  return {
    canDecide: true,
    readonlyMode: false,
    onSafeNavigate: vi.fn(),
    onInspectModal: vi.fn(),
    onAgentContinue: vi.fn().mockResolvedValue(undefined),
    directApiHandlers: {
      'memory.undo_personal': vi.fn().mockResolvedValue({ undone: true }),
    },
    onHitlDecide: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('工作台系统写操作与双层记忆 A2UI 业务卡', () => {
  it('SystemOpConfirmCard：L3 强审批卡展示风险提示且无渐进授权勾选，无权角色隐藏按钮', () => {
    const host = createMockHost();
    const { rerender } = render(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <SystemOpConfirmCard
          mode="CONFIRM"
          approvalId="hitl_test_001"
          level="L3_STRONG_APPROVAL"
          operationTitle="冻结门店"
          targetDisplayName="西湖店"
          diffRows={[{ label: '门店状态', before: '正常营业', after: '已冻结', highlight: true }]}
          riskNotice="确认后将强制下线该门店 2 名在线成员（张三、李四）"
          affectedNames={['张三', '李四']}
          confirmLabel="确认冻结门店"
          confirmTone="danger"
          allowProgressiveTrust={false}
          canDecide
        />
      </LiquidActionProvider>,
    );

    expect(screen.getByText('重要操作，请核对')).toBeTruthy();
    expect(screen.getByText(/强制下线该门店 2 名在线成员/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '确认冻结门店' })).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();

    rerender(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <SystemOpConfirmCard
          mode="CONFIRM"
          approvalId="hitl_test_001"
          level="L3_STRONG_APPROVAL"
          operationTitle="冻结门店"
          targetDisplayName="西湖店"
          canDecide={false}
          cannotDecideReason="仅企业老板可审批"
        />
      </LiquidActionProvider>,
    );
    expect(screen.queryByRole('button', { name: '确认冻结门店' })).toBeNull();
    expect(screen.getByText('仅企业老板可审批')).toBeTruthy();
  });

  it('SystemOpConfirmCard RECEIPT 模式：展示短信失败降级提示并支持站内深链跳转与相对邀请链接拼接 origin 复制', () => {
    const host = createMockHost();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const { rerender } = render(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <SystemOpConfirmCard
          mode="RECEIPT"
          operationTitle="已创建成员「张三」"
          degradedNotice="操作已生效，但密码短信发送失败，请前往团队管理页重发"
          fallbackRoutePath="/settings/team"
          fallbackRouteLabel="前往团队管理页重发"
        />
      </LiquidActionProvider>,
    );

    expect(screen.getByText('短信发送失败')).toBeTruthy();
    expect(screen.getByText(/密码短信发送失败/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '前往团队管理页重发' }));
    expect(host.onSafeNavigate).toHaveBeenCalledWith('/settings/team');

    // CR-04：相对路径邀请链接复制时应自动拼接当前站点 origin
    rerender(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <SystemOpConfirmCard
          mode="RECEIPT"
          operationTitle="已生成「西湖店 · 门店专员」邀请链接"
          receiptSummary="有效期至 2026-12-24"
          copyableLink="/invite/tok_947_demo"
          copyableLinkLabel="复制邀请链接"
        />
      </LiquidActionProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '复制邀请链接' }));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/invite/tok_947_demo`);
  });

  it('BusinessProfileUpdateCard：支持取消勾选维度并经 HITL_DECISION 提交 APPROVED_WITH_EDITS', () => {
    const host = createMockHost();
    render(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <BusinessProfileUpdateCard
          approvalId="hitl_prof_001"
          scope="TENANT"
          canDecide
          items={[
            { key: 'industry', label: '行业与品类', beforeValue: null, afterValue: '高端轻医美', maxLength: 200 },
            { key: 'priceBand', label: '客单价区间', beforeValue: '1000-2000', afterValue: '3000-8000', maxLength: 100 },
          ]}
        />
      </LiquidActionProvider>,
    );

    expect(screen.getByRole('button', { name: '确认更新（2 项）' })).toBeTruthy();
    // a11y：点击维度文字标签（<label htmlFor>）与复选框共享单命中目标，可直接取消勾选
    fireEvent.click(screen.getByText('客单价区间'));
    fireEvent.click(screen.getByRole('button', { name: '确认更新（1 项）' }));

    expect(host.onHitlDecide).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'HITL_DECISION',
        approvalId: 'hitl_prof_001',
        decision: 'APPROVED_WITH_EDITS',
        editedArgs: expect.objectContaining({
          scope: 'TENANT',
          selectedKeys: ['industry'],
          updates: [{ key: 'industry', value: '高端轻医美' }],
        }),
      }),
    );
  });

  it('PersonalMemoryNoticeBar：点击撤销触发 DIRECT_API，回放已撤销态不渲染按钮', () => {
    const host = createMockHost();
    const { rerender } = render(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <PersonalMemoryNoticeBar
          memoryId="mem_user_001"
          summary="汇报先给结论，最多列 3 条重点"
          actionMode="CREATED"
        />
      </LiquidActionProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '管理' }));
    expect(host.onInspectModal).toHaveBeenCalledWith({ modalKind: 'memory_manager', refId: 'personal' });

    fireEvent.click(screen.getByRole('button', { name: '撤销' }));
    expect(host.directApiHandlers?.['memory.undo_personal']).toHaveBeenCalled();

    rerender(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <PersonalMemoryNoticeBar
          memoryId="mem_user_001"
          summary="汇报先给结论，最多列 3 条重点"
          actionMode="CREATED"
          resolvedState={{ status: 'UNDONE', undoneAt: '2026-12-17T04:00:00.000Z' }}
        />
      </LiquidActionProvider>,
    );
    expect(screen.getByText('已撤销该条个人偏好')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '撤销' })).toBeNull();
  });

  it('HitlApprovalCard 收敛态仅 APPROVED 渲染绿勾，REJECTED/EXPIRED/CANCELLED 使用中性图标（B3-P1-01）', () => {
    const host = createMockHost();
    const { container, rerender } = render(
      <LiquidActionProvider adapter={host} surfaceId="sfc_hitl_1" catalogId="lingshu.business">
        <HitlApprovalCard
          approvalId="hitl_tone_01"
          level="L2_INLINE_CONFIRM"
          title="对外发布稿件"
          summary="发布门店活动稿"
          resolvedState={{ status: 'APPROVED', decidedAt: '2026-12-24T08:00:00.000Z' }}
        />
      </LiquidActionProvider>,
    );
    expect(container.querySelector('.text-success')).not.toBeNull();

    for (const status of ['REJECTED', 'EXPIRED', 'CANCELLED'] as const) {
      rerender(
        <LiquidActionProvider adapter={host} surfaceId="sfc_hitl_1" catalogId="lingshu.business">
          <HitlApprovalCard
            approvalId="hitl_tone_01"
            level="L2_INLINE_CONFIRM"
            title="对外发布稿件"
            summary="发布门店活动稿"
            resolvedState={{ status, decidedAt: '2026-12-24T08:00:00.000Z' }}
          />
        </LiquidActionProvider>,
      );
      expect(container.querySelector('.text-success')).toBeNull();
    }
  });

  it('HitlApprovalCard 收到 409 conflictSynced 时不渲染红错，展示中性同步提示并禁用按钮，待快照回流自动收敛', async () => {
    const host = createMockHost({
      onHitlDecide: vi.fn().mockResolvedValue({ preferenceCreatedId: null, conflictSynced: true }),
    });
    const { container, rerender } = render(
      <LiquidActionProvider adapter={host} surfaceId="sfc_hitl_409" catalogId="lingshu.business">
        <HitlApprovalCard
          approvalId="hitl_409_01"
          level="L2_INLINE_CONFIRM"
          title="对外发布稿件"
          summary="发布门店活动稿"
        />
      </LiquidActionProvider>,
    );

    const approveBtn = screen.getByRole('button', { name: '确认执行' });
    fireEvent.click(approveBtn);

    await waitFor(() => {
      expect(screen.getByText('该审批已被其他成员处理，正在同步最新状态…')).toBeTruthy();
    });
    expect(container.querySelector('.bg-danger-subtle')).toBeNull();
    expect((screen.getByRole('button', { name: '确认执行' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: '驳回' }) as HTMLButtonElement).disabled).toBe(true);

    rerender(
      <LiquidActionProvider adapter={host} surfaceId="sfc_hitl_409" catalogId="lingshu.business">
        <HitlApprovalCard
          approvalId="hitl_409_01"
          level="L2_INLINE_CONFIRM"
          title="对外发布稿件"
          summary="发布门店活动稿"
          resolvedState={{ status: 'APPROVED', decidedAt: '2027-01-01T08:00:00.000Z' }}
        />
      </LiquidActionProvider>,
    );
    expect(screen.queryByText('该审批已被其他成员处理，正在同步最新状态…')).toBeNull();
    expect(screen.getByText('已批准')).toBeTruthy();
  });
});
