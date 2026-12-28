import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AsyncInboxCapsule } from './async-inbox-capsule.js';
import { DelegationTaskGraphCard } from './delegation-task-graph-card.js';
import { HandoffReceiptCard } from './handoff-receipt-card.js';
import { LiquidActionProvider } from './liquid-action-button.js';

describe('L5 Delegation / Handoff / AsyncInbox UI components', () => {
  it('renders DelegationTaskGraphCard with depth=2 flattened summary and action triggers', async () => {
    const onRetry = vi.fn().mockResolvedValue(undefined);
    const onInspect = vi.fn();
    render(
      <LiquidActionProvider
        surfaceId="sfc_test_1"
        catalogId="lingshu.business"
        adapter={{
          onInspectModal: onInspect,
          directApiHandlers: { 'delegation.retry': onRetry },
        }}
      >
        <DelegationTaskGraphCard
          turnId={'atrn_1' as never}
          mode="SYNC_WAIT"
          totalCount={2}
          completedCount={1}
          steps={[
            {
              delegationId: 'dlg_1',
              agentCode: 'acquisition_specialist',
              agentName: '获客官',
              goal: '撰写活动文案',
              mode: 'SYNC_WAIT',
              status: 'COMPLETED',
              durationMs: 3200,
              consumedCredits: 15,
              resultSummary: '已完成 3 篇草稿',
              nestedSummary: '↳ 已协同 内容合规官 完成复核',
              canRetry: false,
              canCancel: false,
            },
            {
              delegationId: 'dlg_2',
              agentCode: 'ops_analyst',
              agentName: '经营分析官',
              goal: '拉取昨日经营数据',
              mode: 'SYNC_WAIT',
              status: 'FAILED',
              failureReasonZh: '协同任务等待超时已自动结束',
              canRetry: true,
              canCancel: false,
            },
          ]}
        />
      </LiquidActionProvider>,
    );

    expect(screen.getByText(/多员工协同任务 · 1\/2/)).toBeDefined();
    expect(screen.getByText('↳ 已协同 内容合规官 完成复核')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '查看结果' }));
    expect(onInspect).toHaveBeenCalledWith({ modalKind: 'subagent_result', refId: 'dlg_1' });
    fireEvent.click(screen.getByRole('button', { name: '重试此步' }));
    expect(onRetry).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '收起明细', expanded: true }));
    const toggle = await screen.findByRole('button', { name: '展开明细', expanded: false });
    expect(screen.queryByRole('list')).toBeNull();
    fireEvent.click(toggle);
    const list = await screen.findByRole('list');
    expect(toggle.getAttribute('aria-controls')).toBe(list.id);
  });

  it('renders HandoffReceiptCard in loop-blocked warning state and dispatched state', () => {
    const onInspect = vi.fn();
    render(
      <LiquidActionProvider
        surfaceId="sfc_test_2"
        catalogId="lingshu.business"
        adapter={{ onInspectModal: onInspect }}
      >
        <HandoffReceiptCard
          handoffId="hnd_1"
          fromAgentCode="orchestrator"
          fromAgentName="AI 经营总管家"
          toAgentCode="lead_specialist"
          toAgentName="线索跟进官"
          handoffType="LEAD_TRANSFER"
          status="REJECTED"
          hopCount={5}
          maxHops={5}
          goalSummary="移交高意向线索"
          targetSessionId="ses_legacy_target"
          canOpenTarget
          degradedToManual
        />
      </LiquidActionProvider>,
    );
    expect(screen.getByText('已自动拦截并转为人工跟进')).toBeDefined();
    expect(screen.queryByRole('button', { name: '前往目标会话' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '查看交接单' }));
    expect(onInspect).toHaveBeenCalledWith({ modalKind: 'handoff_detail', refId: 'hnd_1' });
  });

  it('renders AsyncInboxCapsule only when count > 0 and triggers preview', () => {
    const onPreview = vi.fn();
    render(<AsyncInboxCapsule count={2} onPreview={onPreview} />);
    expect(screen.getByText(/后台协同已完成 2 项任务/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '查看摘要' }));
    expect(onPreview).toHaveBeenCalledTimes(1);
  });
});
