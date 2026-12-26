// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CommentLeadItemId, CommentScanBatchId } from '@lingshu/shared';
import { CommentLeadRadarCard } from './comment-lead-radar-card.js';
import { LiquidActionProvider } from './liquid-action-button.js';

describe('CommentLeadRadarCard', () => {
  afterEach(() => {
    cleanup();
  });
  const baseProps = {
    cardMode: 'REAL_RESULT' as const,
    batchId: 'cmtb_test123' as CommentScanBatchId,
    scanMode: 'TARGET_WORK' as const,
    platform: 'douyin' as const,
    platformLabel: '抖音',
    workTitle: '上海静安护肤爆款探店视频',
    workUrl: 'https://www.douyin.com/video/73901',
    totalScanned: 50,
    highIntentCount: 2,
    localHighCount: 1,
    showLocalFilter: true,
    riskCircuitOpen: true,
    replyMode: 'LIGHT_COPY' as const,
    canTogglePrefill: true,
    lockedCount: 1,
    items: [
      {
        itemId: 'cmti_1' as CommentLeadItemId,
        authorNickname: '静安林小姐',
        ipLocation: '上海',
        isLocalMatch: true,
        commentText: '请问多少钱一次？门店在哪里',
        intentLevel: 'A' as const,
        intentTags: ['问价', '问地址'],
        targetCommentUrl: 'https://www.douyin.com/video/73901',
        publicReplyFriendly: '详情和门店指引都在主页置顶啦～',
        publicReplyProfessional: '您好，完整价目和门店地址可查看主页置顶说明。',
        privateReplyScript: '您好，这边发您预约短链。',
        compliancePassed: true,
        actionStatus: 'PENDING' as const,
        isLockedByPlan: false,
      },
      {
        itemId: 'cmti_2' as CommentLeadItemId,
        authorNickname: '杭***',
        ipLocation: '浙江',
        isLocalMatch: false,
        commentText: '该条高意向评论已在当前体验版锁定，升级套餐后即可解锁完整原文与防吞评话术。',
        intentLevel: 'A' as const,
        intentTags: ['问价'],
        targetCommentUrl: 'https://www.douyin.com/video/73901',
        compliancePassed: true,
        actionStatus: 'PENDING' as const,
        isLockedByPlan: true,
      },
    ],
  };

  it('renders safety badge, risk partial notice, local tab filter, script tone switch, and safe external link', () => {
    render(
      <LiquidActionProvider
        surfaceId="sfc_test_924"
        catalogId="lingshu.business"
        adapter={{ onSafeNavigate: vi.fn(), onInspectModal: vi.fn() }}
      >
        <CommentLeadRadarCard {...baseProps} />
      </LiquidActionProvider>,
    );

    expect(screen.getByText(/安全只读 · 不自动发送/)).toBeTruthy();
    expect(screen.getByText(/触发平台频率保护/)).toBeTruthy();
    expect(screen.getByText('静安林小姐')).toBeTruthy();
    expect(screen.getByText('详情和门店指引都在主页置顶啦～')).toBeTruthy();

    // Switch script tone to professional
    fireEvent.click(screen.getByRole('button', { name: '专业回复' }));
    expect(screen.getByText('您好，完整价目和门店地址可查看主页置顶说明。')).toBeTruthy();

    // Switch group tab to ALL to reveal locked item
    fireEvent.click(screen.getByRole('tab', { name: /全部线索/ }));
    expect(screen.getByText('杭***')).toBeTruthy();

    // Safe external link with target=_blank & rel=noopener noreferrer
    const link = screen.getByRole('link', { name: '前往评论区回复 静安林小姐' });
    expect(link.getAttribute('href')).toBe('https://www.douyin.com/video/73901');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('dispatches INSPECT_NAV modal when clicking enable desktop prefill', () => {
    const onInspectModal = vi.fn();
    render(
      <LiquidActionProvider
        surfaceId="sfc_test_924"
        catalogId="lingshu.business"
        adapter={{ onInspectModal }}
      >
        <CommentLeadRadarCard {...baseProps} />
      </LiquidActionProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '开启桌面端辅助定位预填' }));
    expect(onInspectModal).toHaveBeenCalledWith(
      expect.objectContaining({ modalKind: 'comment_prefill_risk_confirm' }),
    );
  });

  it('auto-ingests uningested TARGET_WORK item as CONTACTING when copying reply script (P1-2)', async () => {
    const ingestHandler = vi.fn().mockResolvedValue({ ingestedCount: 1 });
    render(
      <LiquidActionProvider
        surfaceId="sfc_test_924_copy"
        catalogId="lingshu.business"
        adapter={{ directApiHandlers: { 'comment_mining.ingest_lead': ingestHandler } }}
      >
        <CommentLeadRadarCard {...baseProps} />
      </LiquidActionProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /复制话术/ }));
    await waitFor(() => {
      expect(ingestHandler).toHaveBeenCalledWith({
        itemIds: ['cmti_1'],
        initialStatus: 'CONTACTING',
      });
    });
  });

  it('renders AGENT_CONTINUE optimize hook button in ZERO_INTENT state (P1-2 / AC-09)', () => {
    const onAgentContinue = vi.fn().mockResolvedValue(undefined);
    render(
      <LiquidActionProvider
        surfaceId="sfc_test_924_zero"
        catalogId="lingshu.business"
        adapter={{ onAgentContinue }}
      >
        <CommentLeadRadarCard
          {...baseProps}
          cardMode="ZERO_INTENT"
          highIntentCount={0}
          localHighCount={0}
          lockedCount={0}
          atmosphereSummary="评论以打卡和赞美为主，缺少明确的问价或预约意图。"
          items={[]}
        />
      </LiquidActionProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '优化下期引导话术' }));
    expect(onAgentContinue).toHaveBeenCalledWith(
      expect.objectContaining({ actionName: 'comment_mining.optimize_hook' }),
      expect.stringContaining('优化下期作品的引导转化话术'),
    );
  });
});
