// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IdFactory } from '@lingshu/shared';
import { LiquidActionProvider } from './liquid-action-button.js';
import { WecomCodeConfirmCard, WecomDailyBriefCard, WecomOpsConfirmCard } from './wecom-cards.js';
import { WecomGroupBroadcastConfirmCard, WecomGroupCodeConfirmCard } from './wecom-group-cards.js';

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

    expect(screen.getByText('来源渠道')).toBeTruthy();
    expect(screen.getByText('抖音')).toBeTruthy();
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

  it('Feature 927: WecomGroupCodeConfirmCard renders actions in footerActions and poster button in convergedAction', async () => {
    const onHitlDecide = vi.fn().mockResolvedValue({});
    const onInspectModal = vi.fn();
    const approvalId = IdFactory.hitlApproval();
    const storeId = IdFactory.store();
    const entryId = IdFactory.wecomChannelEntry();

    render(
      <LiquidActionProvider
        surfaceId="sfc_wecom_927_1"
        catalogId="lingshu.business"
        adapter={{ onHitlDecide, onInspectModal }}
      >
        <WecomGroupCodeConfirmCard
          approvalId={approvalId}
          canDecide
          name="朝阳周末福利群活码"
          storeId={storeId}
          storeName="朝阳旗舰店"
          sourceChannel="DOUYIN"
          groupChatIds={['wr_1', 'wr_2']}
          groupNames={['福利1群', '福利2群']}
          autoCreateRoom
          roomBaseName="朝阳福利群"
          createdEntryId={entryId}
          createdQrUrl="https://wework.qpic.cn/qr_demo"
        />
      </LiquidActionProvider>,
    );

    const approveBtn = screen.getByRole('button', { name: '确认创建活码' });
    expect(approveBtn.closest('footer')).not.toBeNull();
    fireEvent.click(approveBtn);

    await waitFor(() => expect(onHitlDecide).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/客户群活码「朝阳周末福利群活码」/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '查看活码海报' }));
    expect(onInspectModal).toHaveBeenCalledWith({
      modalKind: 'wecom_group_code_poster',
      refId: entryId,
    });
  });

  it('Feature 927: WecomGroupBroadcastConfirmCard locks outer approval actions while editing and supports thumbnail preview', async () => {
    const onHitlDecide = vi.fn().mockResolvedValue({});
    const approvalId = IdFactory.hitlApproval();
    const broadcastId = IdFactory.wecomGroupBroadcast();
    const assetId = IdFactory.asset();

    render(
      <LiquidActionProvider
        surfaceId="sfc_wecom_927_2"
        catalogId="lingshu.business"
        adapter={{ onHitlDecide }}
      >
        <WecomGroupBroadcastConfirmCard
          broadcastId={broadcastId}
          approvalId={approvalId}
          canDecide
          title="周末老客福利群发"
          contentText="原始合规文案内容"
          targetGroupCount={3}
          targetGroupNames={['福利1群', '福利2群', '福利3群']}
          ownerCount={2}
          skippedDailyLimitCount={1}
          assets={[{ assetId, title: '门店实拍.jpg', thumbUrl: 'https://example.com/thumb.jpg' }]}
          quotaRemainingAfter={9}
          deepLinkPath="/scrm?tab=groups"
        />
      </LiquidActionProvider>,
    );

    // 1. 审批按钮位于唯一底部 footer
    expect(screen.getByRole('button', { name: '批准下发群主确认' }).closest('footer')).not.toBeNull();
    expect(screen.getByText(/已自动避开今日已触达 1 个群/)).toBeTruthy();

    // 2. 点击缩略图打开放大预览弹窗
    fireEvent.click(screen.getByRole('button', { name: '预览附件 门店实拍.jpg' }));
    const closeBtns = screen.getAllByRole('button', { name: '关闭' });
    expect(closeBtns.length).toBeGreaterThan(0);
    fireEvent.click(closeBtns[0]!);

    // 3. 进入编辑态：外层审批按钮必须隐藏锁定，仅保留「取消修改 / 保存微调」
    fireEvent.click(screen.getByRole('button', { name: '行内改稿' }));
    expect(screen.queryByRole('button', { name: '取消群发' })).toBeNull();
    expect(screen.queryByRole('button', { name: '批准下发群主确认' })).toBeNull();
    expect(screen.getByRole('button', { name: '取消修改' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '保存微调' })).toBeTruthy();

    // 修改后点「取消修改」还原原稿
    const textarea = screen.getByLabelText('客户群群发正文') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '临时改动文案' } });
    fireEvent.click(screen.getByRole('button', { name: '取消修改' }));
    expect(screen.getByText('原始合规文案内容')).toBeTruthy();

    // 再次编辑并保存微调 -> 审批动作切换为 APPROVED_WITH_EDITS
    fireEvent.click(screen.getByRole('button', { name: '行内改稿' }));
    fireEvent.change(screen.getByLabelText('客户群群发正文'), { target: { value: '微调后的合规群发正文' } });
    fireEvent.click(screen.getByRole('button', { name: '保存微调' }));

    fireEvent.click(screen.getByRole('button', { name: '保存改稿并下发群主' }));
    await waitFor(() => expect(onHitlDecide).toHaveBeenCalledTimes(1));
    expect(onHitlDecide).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: 'APPROVED_WITH_EDITS',
        editedArgs: { broadcastId, contentText: '微调后的合规群发正文' },
      }),
    );
  });
});
