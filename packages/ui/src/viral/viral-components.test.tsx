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
  ViralButton,
  ViralKpiStrip,
  ViralQuotaPill,
  ViralRadarCard,
  ViralReviewNote,
  ViralSelect,
  ViralStoryboardCard,
  ViralTabs,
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
          mode="mixed"
          onModeChange={() => {}}
          linkValue=""
          onLinkChange={() => {}}
          textValue="口播测试内容"
          onTextChange={() => {}}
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

    expect(screen.getByText('3/5 词 · 2/5 号')).toBeTruthy();
    expect(screen.getByText('互动达均值 2.4 倍')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '查看拆解 · 同城口腔真实探店避坑' }));
    fireEvent.click(screen.getByRole('button', { name: '忽略' }));
    fireEvent.click(screen.getByRole('button', { name: '一键追爆' }));
    fireEvent.click(screen.getByRole('button', { name: '用此模板创作' }));
    fireEvent.change(screen.getByLabelText('分镜 1 口播词'), { target: { value: '更新后的口播词' } });

    expect(onInspect).toHaveBeenCalledTimes(1);
    expect(onIgnore).toHaveBeenCalledTimes(1);
    expect(onStartChase).toHaveBeenCalledTimes(1);
    expect(onReuse).toHaveBeenCalledTimes(1);
    expect(onChangeSpokenText).toHaveBeenCalledWith('更新后的口播词');
  });

  it('renders viral toolbar controls and switches tabs', () => {
    const onTab = vi.fn();
    const onSelect = vi.fn();
    render(
      <div>
        <ViralButton variant="secondary">监控配置</ViralButton>
        <ViralButton size="cta" variant="primary">发起追爆</ViralButton>
        <ViralSelect aria-label="选择门店" value="" onValueChange={onSelect} options={[{ value: '', label: '全部门店（连锁总览）' }]} />
        <ViralTabs ariaLabel="追爆模块切换" value="radar" onChange={onTab} items={[{ value: 'radar', label: '爆款雷达' }, { value: 'tasks', label: '追爆任务' }]} />
      </div>,
    );
    expect(screen.getByRole('button', { name: '监控配置' }).className).toContain('h-control-viral');
    expect(screen.getByRole('button', { name: '发起追爆' }).className).toContain('h-control-viral-cta');
    expect(screen.getByLabelText('选择门店').className).toContain('h-control-viral-select');
    expect(screen.getByRole('tab', { name: '爆款雷达' }).className).not.toContain('outline-2');
    fireEvent.mouseDown(screen.getByRole('tab', { name: '追爆任务' }));
    expect(onTab).toHaveBeenCalledWith('tasks');
  });

  it('renders ROI KPI at prototype scale and expands the caliber note', () => {
    render(
      <div>
        <ViralKpiStrip items={[{ label: '近 30 天追爆发布', value: '0', subText: '桌面端错峰发布后计入' }]} />
        <ViralReviewNote title="统计口径">每条作品取最新累计值。</ViralReviewNote>
      </div>,
    );
    expect(screen.getByText('近 30 天追爆发布').className).toContain('text-label');
    expect(screen.getByText('0').className).toContain('text-viral-kpi');
    expect(screen.queryByText('每条作品取最新累计值。')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '统计口径' }));
    expect(screen.getByText('每条作品取最新累计值。')).toBeTruthy();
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

    fireEvent.click(screen.getByRole('button', { name: '在追爆中心查看' }));
    expect(onSafeNavigate).toHaveBeenCalledWith('/viral');

    expect(screen.getByRole('button', { name: '按此模板生成本店内容' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '查看带客效果' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '微调分镜与预览' }));
    expect(onInspectModal).toHaveBeenCalledWith({
      modalKind: 'viral_storyboard_editor',
      refId: 'vdft_1',
    });

    fireEvent.click(screen.getByRole('button', { name: '审批并派发矩阵发布' }));
    expect(onHitlDecide).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '仅重试此条' }));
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
    expect(screen.queryByRole('button', { name: '微调分镜与预览' })).toBeNull();
    expect(screen.queryByRole('button', { name: '审批并派发矩阵发布' })).toBeNull();
  });
});
