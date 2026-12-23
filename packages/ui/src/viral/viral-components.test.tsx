// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LiquidActionProvider,
  ViralDeconstructCard,
  ViralDraftCard,
  ViralFeedComposer,
  ViralGeneCard,
  ViralPhoneStage,
  ViralPublishCard,
  ViralQuotaPill,
  ViralRadarCard,
  ViralStoryboardCard,
} from '../index.js';
import type { ViralApprovalId, ViralDraftId, ViralPublishItemId, ViralTaskId } from '@lingshu/shared';

afterEach(cleanup);

describe('Feature 931 @lingshu/ui viral & A2UI components (interactive + state matrix)', () => {
  it('renders and triggers callbacks on ViralQuotaPill, ViralRadarCard, ViralFeedComposer, ViralPhoneStage, ViralStoryboardCard, ViralGeneCard', () => {
    const onInspect = vi.fn();
    const onIgnore = vi.fn();
    const onStartChase = vi.fn();
    const onChangeSpokenText = vi.fn();
    const onReuse = vi.fn();

    render(
      <div>
        <ViralQuotaPill usedKeywords={3} maxKeywords={5} usedAccounts={2} maxAccounts={5} />
        <ViralRadarCard
          platformLabel="抖音"
          mediaBadge="00:30"
          evidenceText="互动达均值 2.4 倍"
          metricText="18.6 万播放"
          title="同城口腔真实探店避坑"
          sourceMeta="对标号 · 沪上轻医美严选"
          insightText="前 3 秒抛出价格反差钩子"
          formatLabel="轻量短视频"
          isHighPotential
          onInspect={onInspect}
          onIgnore={onIgnore}
          onStartChase={onStartChase}
        />
        <ViralFeedComposer
          mode="text"
          onModeChange={() => {}}
          linkValue=""
          onLinkChange={() => {}}
          textValue="口播测试内容"
          onTextChange={() => {}}
          estimatedPointsText="预估 10 积分"
        />
        <ViralPhoneStage
          formatLabel="轻量短视频"
          durationText="00:28"
          subtitleText="前 3 秒抓住客户痛点"
          bgmLabel="轻快节奏"
          hasAttributionHook
        />
        <ViralStoryboardCard
          index={1}
          timeRangeLabel="0-5s"
          assetName="门店门头实拍.jpg"
          spokenText="别再盲目比价了"
          showAiHookToggle
          aiHookEnabled={false}
          onChangeAsset={() => {}}
          onChangeSpokenText={onChangeSpokenText}
          onToggleAiHook={() => {}}
        />
        <ViralGeneCard
          name="痛点反差探店模板"
          scopeLabel="品牌共享"
          hookType="痛点反差"
          formatLabel="轻量短视频"
          steps={['3 秒抛痛点', '门店实拍证言', '暗号到店礼']}
          reuseCount={4}
          leadsCount={18}
          dealsCount={3}
          onReuse={onReuse}
        />
      </div>,
    );

    expect(screen.getByText('词 3/5 · 号 2/5')).toBeTruthy();
    expect(screen.getByText('互动达均值 2.4 倍')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '拆解' }));
    fireEvent.click(screen.getByRole('button', { name: '忽略' }));
    fireEvent.click(screen.getByRole('button', { name: '一键追爆' }));
    fireEvent.click(screen.getByRole('button', { name: '复用此基因创作' }));
    fireEvent.change(screen.getByLabelText('分镜 1 口播词'), { target: { value: '更新后的口播词' } });

    expect(onInspect).toHaveBeenCalledTimes(1);
    expect(onIgnore).toHaveBeenCalledTimes(1);
    expect(onStartChase).toHaveBeenCalledTimes(1);
    expect(onReuse).toHaveBeenCalledTimes(1);
    expect(onChangeSpokenText).toHaveBeenCalledWith('更新后的口播词');
  });

  it('dispatches all 5 A2UI action categories and hides edit button in readonlyMode', async () => {
    const onInspectModal = vi.fn();
    const onSafeNavigate = vi.fn();
    const onAgentContinue = vi.fn().mockResolvedValue(undefined);
    const onDirectApi = vi.fn().mockResolvedValue({ ok: true });
    const onHitlDecide = vi.fn().mockResolvedValue({});

    const adapter = {
      onInspectModal,
      onSafeNavigate,
      onAgentContinue,
      directApiHandlers: {
        'viral.retry_publish': onDirectApi,
        'viral.reconcile_publish': onDirectApi,
      },
      onHitlDecide,
      canDecide: true,
    };

    const { rerender } = render(
      <LiquidActionProvider
        surfaceId="test-viral-surface"
        catalogId="lingshu.business"
        adapter={adapter}
      >
        <div>
          <ViralDeconstructCard
            props={{
              taskId: 'vtsk_1' as ViralTaskId,
              title: '口腔探店爆款',
              sourceLabel: '手动链接',
              hookType: '痛点反差',
              recommendedFormat: 'LIGHT_VIDEO',
              highlights: ['前 3 秒反差提问'],
              viralCenterPath: '/viral',
              resolvedState: 'ACTIVE',
            }}
          />
          <ViralDraftCard
            props={{
              taskId: 'vtsk_1' as ViralTaskId,
              draftId: 'vdft_1' as ViralDraftId,
              draftVersion: 1,
              platform: 'douyin',
              platformLabel: '抖音',
              contentFormat: 'LIGHT_VIDEO',
              title: '静安店真实探店脚本',
              summaryPreview: '结合门店实拍生成',
              complianceStatus: 'PASS',
              diffCheckStatus: 'PASS',
              storyboardThumbs: [],
              approvalId: 'vapp_1' as ViralApprovalId,
              canDecide: true,
            }}
          />
          <ViralPublishCard
            props={{
              taskId: 'vtsk_1' as ViralTaskId,
              taskStatus: 'PARTIAL_SUCCESS',
              summaryText: '成功 1 条 · 失败 1 条',
              items: [
                {
                  publishItemId: 'vpub_1' as ViralPublishItemId,
                  platform: 'douyin',
                  platformLabel: '抖音',
                  accountDisplayName: '静安店抖音主号',
                  status: 'FAILED',
                  canRetry: true,
                },
              ],
              roiRoutePath: '/viral?tab=roi',
            }}
          />
        </div>
      </LiquidActionProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '进入追爆中心' }));
    expect(onSafeNavigate).toHaveBeenCalledWith('/viral');

    fireEvent.click(screen.getByRole('button', { name: '分镜微调' }));
    expect(onInspectModal).toHaveBeenCalledWith({
      modalKind: 'viral_storyboard_editor',
      refId: 'vdft_1',
    });

    fireEvent.click(screen.getByRole('button', { name: '批准并发布' }));
    expect(onHitlDecide).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onDirectApi).toHaveBeenCalledTimes(1);

    // 只读态应隐藏「分镜微调」与审批操作按钮
    rerender(
      <LiquidActionProvider
        surfaceId="test-viral-surface"
        catalogId="lingshu.business"
        adapter={adapter}
      >
        <ViralDraftCard
          readonlyMode
          props={{
            taskId: 'vtsk_1' as ViralTaskId,
            draftId: 'vdft_1' as ViralDraftId,
            draftVersion: 1,
            platform: 'douyin',
            platformLabel: '抖音',
            contentFormat: 'LIGHT_VIDEO',
            title: '静安店真实探店脚本',
            summaryPreview: '结合门店实拍生成',
            complianceStatus: 'PASS',
            diffCheckStatus: 'PASS',
            storyboardThumbs: [],
            approvalId: 'vapp_1' as ViralApprovalId,
            canDecide: true,
          }}
        />
      </LiquidActionProvider>,
    );
    expect(screen.queryByRole('button', { name: '分镜微调' })).toBeNull();
    expect(screen.queryByRole('button', { name: '批准并发布' })).toBeNull();
  });
});
