// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  IdFactory,
  SidebarAiAdoptBodySchema,
  SidebarAiAssistBodySchema,
  SidebarArchiveContactBodySchema,
  SidebarGroupAiAssistBodySchema,
  SidebarProgressBodySchema,
  type LeadActivityId,
  type LeadId,
  type SidebarSingleBriefDto,
  type StoreId,
} from '@lingshu/shared';
import { GroupChatCopilotView } from './GroupChatCopilotView';
import { SingleChatCopilotView } from './SingleChatCopilotView';
import type { SidebarGroupOverviewDto } from './wecom-sidebar.api';

function makeBrief(overrides?: Partial<SidebarSingleBriefDto>): SidebarSingleBriefDto {
  return {
    archived: true,
    contact: {
      externalUserId: 'ext_001',
      leadId: 'lead_001' as LeadId,
      displayName: '林女士',
      avatarUrl: null,
      sourceChannelLabel: '抖音',
      storeId: 'str_001' as StoreId,
      storeName: '朝阳旗舰店',
    },
    promisedOffer: '到店免费基础检测',
    briefLines: ['近 3 天咨询过周末档期'],
    isColdStart: false,
    defaultOpener: null,
    recommendedConcern: '关心排队',
    presetCapsules: [{ key: 'book_visit', label: '约到店时间', promptHint: '邀约周末到店' }],
    stage: 'CONTACTING',
    nextFollowUpAt: null,
    intentLevel: 'A',
    dealAmountCents: null,
    corpTags: [{ tagId: 't1', name: '高意向' }],
    lastUndoableAction: null,
    aiQuotaState: { limited: false, used: 2, limit: 20, remaining: 18, canUpgradeHint: false },
    historyDetail: { recentActivities: [] },
    ...overrides,
  };
}

function makeGroupOverview(overrides?: Partial<SidebarGroupOverviewDto>): SidebarGroupOverviewDto {
  return {
    group: {
      chatId: 'wr_001',
      name: '朝阳门店 VIP 群',
      memberCount: 120,
      capacity: 200,
      joins7d: 8,
      leaves7d: 1,
      daysSinceLastBroadcast: 3,
      healthStatus: 'HEALTHY',
      ownerName: '张店长',
    },
    highIntentLeads: [
      {
        leadId: 'lead_001' as LeadId,
        externalUserId: 'ext_001',
        customerName: '林女士',
        intentLevel: 'A',
        isFriend: true,
        followMemberName: '王顾问',
        promisedOffer: '到店免费基础检测',
        summaryLines: ['关注：周末基础检测'],
        icebreakerCopy: '您好林女士，周末档期需要帮您预留吗？',
      },
    ],
    canSubmitKbCandidate: true,
    ...overrides,
  };
}

describe('Feature 927 WeCom Sidebar Copilot UI & Schema Contracts', () => {
  it('P0-8 + P1-13 + P1-14: SingleChatCopilotView renders Chinese stage, unarchived banner, server undoable bar, and WON anti-misclick mode', () => {
    const futureIso = new Date(Date.now() + 4 * 60_000).toISOString();
    const { rerender } = render(
      <SingleChatCopilotView
        externalUserId="ext_001"
        brief={makeBrief({
          archived: false,
          stage: null,
          lastUndoableAction: {
            activityId: 'lct_server_001' as LeadActivityId,
            actionLabel: '已预约明天上午跟进',
            createdAt: new Date().toISOString(),
            expiresAt: futureIso,
          },
        })}
        mockMode
        onRefreshBrief={vi.fn()}
      />,
    );

    // 未入池顶区轻提示 + 1 秒入池按钮
    expect(screen.getByText(/该好友尚未入池/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '1 秒入池' })).toBeTruthy();
    // 跨切窗从服务端恢复 5 分钟撤回条
    expect(screen.getByText(/已预约明天上午跟进（5 分钟内可撤回）/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '撤回' })).toBeTruthy();
    // 情景胶囊渲染
    expect(screen.getByRole('button', { name: '约到店时间' })).toBeTruthy();

    // WON 阶段：中文「已成交」徽章 + 切「加成交」隐藏「暂不考虑」
    rerender(
      <SingleChatCopilotView
        externalUserId="ext_001"
        brief={makeBrief({ stage: 'WON' })}
        mockMode
        onRefreshBrief={vi.fn()}
      />,
    );
    expect(screen.getByText('已成交')).toBeTruthy();
    expect(screen.queryByText('WON')).toBeNull();
    expect(screen.getByRole('button', { name: '加成交' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '暂不考虑' })).toBeNull();
  });

  it('P0-9 + P1-15: GroupChatCopilotView hides KB candidate button for LITE and provides copy+openProfile in high-intent modal', () => {
    render(
      <GroupChatCopilotView
        chatId="wr_001"
        overview={makeGroupOverview({ canSubmitKbCandidate: false })}
        mockMode
      />,
    );

    // LITE 套餐不渲染沉淀好问答按钮
    expect(screen.queryByRole('button', { name: '沉淀好问答' })).toBeNull();

    // 打开高意向名单弹窗，验证提供纯剪贴板复制破冰 + 去私聊
    fireEvent.click(screen.getByRole('button', { name: '查看高意向名单' }));
    expect(screen.getByRole('button', { name: '复制破冰话术' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '去私聊' })).toBeTruthy();
  });

  it('P0-4: Strict @lingshu/shared schemas accept aligned sidebar payloads with integer dealAmountCents', () => {
    const storeId = IdFactory.store();
    expect(
      SidebarArchiveContactBodySchema.safeParse({ externalUserId: 'ext_1', storeId }).success,
    ).toBe(true);
    expect(
      SidebarAiAssistBodySchema.safeParse({
        externalUserId: 'ext_1',
        mode: 'REPLY',
        capsuleKey: 'book_visit',
        idempotencyKey: 'sb_ai_123456',
      }).success,
    ).toBe(true);
    expect(
      SidebarAiAdoptBodySchema.safeParse({
        externalUserId: 'ext_1',
        mode: 'REPLY',
        candidateIndex: 0,
      }).success,
    ).toBe(true);
    expect(
      SidebarProgressBodySchema.safeParse({
        externalUserId: 'ext_1',
        action: 'MARK_WON',
        dealAmountCents: Math.round(1980.5 * 100),
        idempotencyKey: 'sb_prog_123456',
      }).success,
    ).toBe(true);
    expect(
      SidebarGroupAiAssistBodySchema.safeParse({
        chatId: 'wr_001',
        questionText: '周末营业吗？',
        idempotencyKey: 'sb_grp_123456',
      }).success,
    ).toBe(true);
  });
});
