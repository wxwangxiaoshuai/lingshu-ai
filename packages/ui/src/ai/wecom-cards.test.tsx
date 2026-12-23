// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IdFactory } from '@lingshu/shared';
import { LiquidActionProvider } from './liquid-action-button.js';
import { WecomCodeConfirmCard, WecomDailyBriefCard, WecomOpsConfirmCard } from './wecom-cards.js';

describe('Feature 930 WeCom A2UI cards (Gap #6)', () => {
  it('WecomDailyBriefCard renders metrics and triggers INSPECT_NAV', () => {
    const onSafeNavigate = vi.fn();
    render(
      <LiquidActionProvider
        surfaceId="sfc_wecom_1"
        catalogId="lingshu.business"
        adapter={{ onSafeNavigate }}
      >
        <WecomDailyBriefCard
          dateLabel="今日实时"
          aiHostedCount={12}
          pendingHumanCount={3}
          todayLeadsCount={8}
          topHandoffReason="客户要求退款"
          deepLinkPath="/scrm?tab=hosting"
        />
      </LiquidActionProvider>,
    );

    expect(screen.getByText('待接管 3')).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy();
    expect(screen.getByText('8')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '打开私域中心' }));
    expect(onSafeNavigate).toHaveBeenCalledWith('/scrm?tab=hosting');
  });

  it('WecomCodeConfirmCard formats sourceChannel, converges locally on approve, shows copy button in convergedAction, and handles !canDecide & errors', async () => {
    const onHitlDecide = vi.fn().mockResolvedValue({});
    const storeId = IdFactory.store();
    const approvalId = IdFactory.hitlApproval();

    const { rerender } = render(
      <LiquidActionProvider
        surfaceId="sfc_wecom_2"
        catalogId="lingshu.business"
        adapter={{ onHitlDecide }}
      >
        <WecomCodeConfirmCard
          approvalId={approvalId}
          canDecide={false}
          name="抖音探店活码"
          entryType="CONTACT_WAY"
          storeId={storeId}
          storeName="静安旗舰店"
          sourceChannel="DOUYIN"
          kfAccountId={null}
          servicerWecomUserIds={['emp_1']}
          targetServicerName="张顾问"
          promisedOffer="到店领体验装"
        />
      </LiquidActionProvider>,
    );

    expect(screen.getByText(/来源渠道：抖音/)).toBeTruthy();
    expect(screen.getByText(/当前角色仅可查看/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '确认创建' })).toBeNull();

    // 可裁决态 -> 点击确认创建 -> 原地收敛
    rerender(
      <LiquidActionProvider
        surfaceId="sfc_wecom_2"
        catalogId="lingshu.business"
        adapter={{ onHitlDecide }}
      >
        <WecomCodeConfirmCard
          approvalId={approvalId}
          canDecide
          name="抖音探店活码"
          entryType="CONTACT_WAY"
          storeId={storeId}
          storeName="静安旗舰店"
          sourceChannel="DOUYIN"
          kfAccountId={null}
          servicerWecomUserIds={['emp_1']}
          targetServicerName="张顾问"
          promisedOffer="到店领体验装"
          createdEntryUrl="https://work.weixin.qq.com/kfid/test"
        />
      </LiquidActionProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '确认创建' }));
    await waitFor(() => expect(onHitlDecide).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/已创建企微入口「抖音探店活码」/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '复制入口链接' })).toBeTruthy();

    // 刷新后带 resolvedState=REJECTED 防复活，不渲染操作按钮
    rerender(
      <LiquidActionProvider
        surfaceId="sfc_wecom_2"
        catalogId="lingshu.business"
        adapter={{ onHitlDecide }}
      >
        <WecomCodeConfirmCard
          approvalId={approvalId}
          canDecide
          resolvedState={{ status: 'REJECTED', decidedAt: new Date().toISOString() }}
          name="抖音探店活码"
          entryType="CONTACT_WAY"
          storeId={storeId}
          storeName="静安旗舰店"
          sourceChannel="DOUYIN"
          kfAccountId={null}
          servicerWecomUserIds={['emp_1']}
          targetServicerName="张顾问"
          promisedOffer={null}
        />
      </LiquidActionProvider>,
    );
    expect(screen.getByText(/已取消创建企微入口「抖音探店活码」/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '确认创建' })).toBeNull();
  });

  it('WecomOpsConfirmCard shows error alert on failure and converges on success', async () => {
    const onHitlDecide = vi.fn().mockRejectedValueOnce(new Error('权限不足')).mockResolvedValueOnce({});
    const approvalId = IdFactory.hitlApproval();

    render(
      <LiquidActionProvider
        surfaceId="sfc_wecom_3"
        catalogId="lingshu.business"
        adapter={{ onHitlDecide }}
      >
        <WecomOpsConfirmCard
          approvalId={approvalId}
          canDecide
          opKind="ADD_HANDOFF_KEYWORD"
          targetLabel="新增转人工词"
          keyword="开发票"
          reasonSummary="客户要求开发票时转人工"
        />
      </LiquidActionProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '确认执行' }));
    expect((await screen.findByRole('alert')).textContent).toContain('权限不足');

    fireEvent.click(screen.getByRole('button', { name: '确认执行' }));
    expect(await screen.findByText(/新增转人工关键词（新增转人工词）：已执行/)).toBeTruthy();
  });
});
