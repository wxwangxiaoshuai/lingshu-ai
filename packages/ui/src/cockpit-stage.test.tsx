import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CockpitAskDock } from './ai/cockpit-ask-dock.js';
import { CockpitFunnel } from './cockpit-funnel.js';
import { CockpitRoiStrip } from './cockpit-roi-strip.js';
import {
  CockpitBriefStrip,
  CockpitHero,
  CockpitKpiGrid,
  CockpitOnboardingGrid,
  CockpitPanel,
  CockpitRankRow,
  CockpitStage,
} from './cockpit-stage.js';

describe('908 经营驾驶舱 @lingshu/ui 组件', () => {
  it('CockpitAskDock 支持推荐词点击、回车提交与禁用态提示', () => {
    const onChange = vi.fn();
    const onSubmit = vi.fn();
    const onSelectSuggestion = vi.fn();

    const { rerender } = render(
      <CockpitAskDock
        value="近7天渠道排行"
        onChange={onChange}
        onSubmit={onSubmit}
        suggestions={['近 7 天线索趋势', '各门店对比']}
        onSelectSuggestion={onSelectSuggestion}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '近 7 天线索趋势' }));
    expect(onSelectSuggestion).toHaveBeenCalledWith('近 7 天线索趋势');

    fireEvent.click(screen.getByRole('button', { name: '生成视图' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);

    rerender(
      <CockpitAskDock
        value="近7天渠道排行"
        onChange={onChange}
        onSubmit={onSubmit}
        suggestions={['近 7 天线索趋势']}
        onSelectSuggestion={onSelectSuggestion}
        disabledReason="当前积分余额不足"
      />,
    );
    expect(screen.getByText('当前积分余额不足')).toBeTruthy();
    expect(screen.getByRole('button', { name: '生成视图' })).toHaveProperty('disabled', true);
  });

  it('CockpitFunnel 展示公域声量（含数据接入中）与 4 阶漏斗下钻回调', () => {
    const onStageClick = vi.fn();
    render(
      <CockpitFunnel
        publicVoiceItems={[
          { key: 'viral', label: '追爆播放', valueText: '12,000', available: true },
          { key: 'geo', label: 'AI 搜索提及率', valueText: '0%', available: false },
        ]}
        stages={[
          { key: 'NEW', label: '新增线索入池', count: 100, conversionPct: null, colorIndex: 1 },
          { key: 'CONTACTED', label: '已触达', count: 60, conversionPct: 60, colorIndex: 2 },
        ]}
        onStageClick={onStageClick}
      />,
    );

    expect(screen.getByText('12,000')).toBeTruthy();
    expect(screen.getByText('数据接入中')).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /已触达/ }));
    expect(onStageClick).toHaveBeenCalledWith('CONTACTED');
  });

  it('CockpitRoiStrip 运营角色不传积分时隐藏积分文本，老板角色展示积分并可打开公式', () => {
    const onOpenFormula = vi.fn();
    const { rerender } = render(
      <CockpitRoiStrip
        savedHours={12.5}
        actionHighlights={[{ label: '企微自动回复', count: 100, unit: '次' }]}
        onOpenFormula={onOpenFormula}
      />,
    );
    expect(screen.queryByText(/同期消耗/)).toBeNull();

    rerender(
      <CockpitRoiStrip
        savedHours={12.5}
        actionHighlights={[{ label: '企微自动回复', count: 100, unit: '次' }]}
        creditConsumedPoints={85}
        isPartialStoreCost
        onOpenFormula={onOpenFormula}
      />,
    );
    expect(screen.getByText(/同期消耗 85 积分/)).toBeTruthy();
    expect(screen.getByText(/仅本店可归属消耗/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '折算公式' }));
    expect(onOpenFormula).toHaveBeenCalledTimes(1);
  });

  it('CockpitStage / Hero / OnboardingGrid / KpiGrid / RankRow / Panel 正常渲染', () => {
    const onStep = vi.fn();
    const onRankClick = vi.fn();
    render(
      <CockpitStage>
        <CockpitHero title="今日 AI 经营早报" badgeLabel="08:30" summary="线索增长 18%" />
        <CockpitBriefStrip title="历史摘要" summary="运行良好" />
        <CockpitOnboardingGrid
          title="3 步点亮"
          progressText="已完成 0 / 1"
          items={[
            {
              key: 'connect',
              indexLabel: '01',
              artKind: 'connect',
              title: '连接企微',
              description: '绑定私域通道',
              ctaLabel: '去连接',
              completed: false,
              isCurrent: true,
              onClick: onStep,
            },
          ]}
        />
        <CockpitKpiGrid
          items={[
            { key: 'NEW_LEADS', label: '新增线索', valueText: '128', deltaText: '+18%', deltaTrend: 'up', accent: true },
          ]}
        />
        <CockpitPanel title="效能排行" urgent>
          <div role="list">
            <CockpitRankRow
              rank={1}
              label="小红书评论"
              subLabel="占比 42%"
              valueText="54 线索"
              fillPct={80}
              onClick={onRankClick}
              ariaLabel="切换到 小红书评论"
            />
          </div>
        </CockpitPanel>
      </CockpitStage>,
    );
    expect(screen.getByText('今日 AI 经营早报')).toBeTruthy();
    expect(screen.getByText('128')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: '效能排行' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /连接企微/ }));
    expect(onStep).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '切换到 小红书评论' }));
    expect(onRankClick).toHaveBeenCalledTimes(1);
  });
});
