import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiquidActionProvider } from './liquid-action-button.js';
import { LeadHandoffCard } from './lead-handoff-card.js';

afterEach(cleanup);

describe('LeadHandoffCard (T6)', () => {
  it('dispatches DIRECT_API lead.retry_handoff on degraded card and INSPECT_NAV to /crm', () => {
    const retryHandler = vi.fn().mockResolvedValue(undefined);
    const onSafeNavigate = vi.fn();

    render(
      <LiquidActionProvider
        surfaceId="sfc_test_1"
        catalogId="lingshu.business"
        adapter={{
          directApiHandlers: {
            'lead.retry_handoff': retryHandler,
          },
          onSafeNavigate,
        }}
      >
        <LeadHandoffCard
          cardRefId="lead_handoff:ld_001:sfc_1"
          handoffId={null}
          leadId="ld_001"
          customerName="王女士"
          sourceChannelName="AI 品牌名片页"
          intentTag="隐形矫正"
          fromAgentName="AI 总管家"
          toAgentCode="private_sales"
          toAgentName="私域销售助手"
          status="DEGRADED"
          summary="线索已安全入池，等待重派"
          degradedReasonZh="线索已安全入池，因当前积分不足暂未唤醒私域销售助手。"
          canRetry
        />
      </LiquidActionProvider>,
    );

    expect(screen.getByText('王女士')).toBeTruthy();
    expect(screen.getByText('待重派')).toBeTruthy();

    const retryBtn = screen.getByRole('button', { name: '重试交接' });
    fireEvent.click(retryBtn);
    expect(retryHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        leadId: 'ld_001',
        cardRefId: 'lead_handoff:ld_001:sfc_1',
        targetAgentCode: 'private_sales',
      }),
    );

    const crmBtn = screen.getByRole('button', { name: '前往线索中心' });
    fireEvent.click(crmBtn);
    expect(onSafeNavigate).toHaveBeenCalledWith('/crm?leadId=ld_001');
  });

  it('opens handoff_detail modal on dispatched state and hides retry button', () => {
    const onInspectModal = vi.fn();

    render(
      <LiquidActionProvider surfaceId="sfc_test_2" catalogId="lingshu.business" adapter={{ onInspectModal }}>
        <LeadHandoffCard
          handoffId="hnd_001"
          leadId="ld_002"
          customerName="李先生"
          fromAgentName="AI 总管家"
          toAgentName="私域销售助手"
          status="DISPATCHED"
          summary="已派发给私域销售助手承接"
        />
      </LiquidActionProvider>,
    );

    expect(screen.queryByRole('button', { name: '重试交接' })).toBeNull();
    const detailBtn = screen.getByRole('button', { name: '查看交接详情' });
    fireEvent.click(detailBtn);
    expect(onInspectModal).toHaveBeenCalledWith({ modalKind: 'handoff_detail', refId: 'hnd_001' });
  });
});
