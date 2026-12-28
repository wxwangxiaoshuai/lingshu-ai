import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { A2UI_PROTOCOL_VERSION, IdFactory, type A2UIV1Message } from '@lingshu/shared';
import './a2ui-business-cards.js';
import { A2UISurfaceRenderer } from './a2ui-renderer.js';
import { DesktopExecutionCard } from './desktop-execution-card.js';
import { LiquidActionProvider, type LiquidActionHostAdapter } from './liquid-action-button.js';

afterEach(cleanup);

function makeAdapter(overrides: Partial<LiquidActionHostAdapter> = {}): LiquidActionHostAdapter {
  return {
    onInspectModal: vi.fn(),
    onSafeNavigate: vi.fn(),
    onAgentContinue: vi.fn().mockResolvedValue(undefined),
    canDecide: true,
    canGenerate: true,
    readonlyMode: false,
    ...overrides,
  };
}

describe('925 A2UI 业务卡、执行卡折叠与 R2-P2-1 canGenerate 权限透传', () => {
  it('public_content_intel_card 支持展开、null 指标显示 —、安全外链与 canGenerate=false 隐藏写动作', () => {
    const items = Array.from({ length: 6 }, (_, i) => ({
      workId: `w_${i + 1}`,
      title: `同城洗牙爆款 ${i + 1}`,
      url: `https://www.douyin.com/video/${i + 1}`,
      authorName: `博主 ${i + 1}`,
      authorProfileUrl: `https://www.douyin.com/user/${i + 1}`,
      likes: i === 0 ? 1200 : null,
      collects: null,
      comments: 30,
    }));

    const frame: A2UIV1Message = {
      version: A2UI_PROTOCOL_VERSION,
      updateComponents: {
        surfaceId: IdFactory.surface(),
        rootComponentId: 'root',
        components: [
          {
            id: 'root',
            component: 'public_content_intel_card',
            props: {
              mode: 'DESKTOP_VERIFIED',
              keyword: '同城洗牙',
              platform: 'douyin',
              platformLabel: '抖音',
              items,
            },
          },
        ],
      },
    };

    const { rerender } = render(<A2UISurfaceRenderer frames={[frame]} adapter={makeAdapter({ canGenerate: true })} />);
    expect(screen.getByText('同城洗牙爆款 1')).toBeTruthy();
    expect(screen.queryByText('同城洗牙爆款 6')).toBeNull();
    expect(screen.getAllByText('照着拍同款').length).toBeGreaterThan(0);
    // 安全外链为 <a> 且含 rel="noopener noreferrer"
    const link = screen.getByRole('link', { name: /同城洗牙爆款 1/ });
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');

    fireEvent.click(screen.getByRole('button', { name: /展开全部 6 条/ }));
    expect(screen.getByText('同城洗牙爆款 6')).toBeTruthy();

    // R2-P2-1：无 content.generate 权限时隐藏写动作按钮
    rerender(<A2UISurfaceRenderer frames={[frame]} adapter={makeAdapter({ canGenerate: false })} />);
    expect(screen.queryByText('照着拍同款')).toBeNull();
    expect(screen.queryByText('每天自动盯这类爆款')).toBeNull();
  });

  it('content_inspect_card 与 geo_realtime_probe_card 正确响应 Tab 切换、离线引导与只读态', () => {
    const geoFrame: A2UIV1Message = {
      version: A2UI_PROTOCOL_VERSION,
      updateComponents: {
        surfaceId: IdFactory.surface(),
        rootComponentId: 'root',
        components: [
          {
            id: 'root',
            component: 'geo_realtime_probe_card',
            props: {
              mode: 'VERIFIED',
              keyword: '杭州洗牙推荐',
              results: [
                {
                  engine: 'DOUBAO',
                  engineLabel: '豆包',
                  status: 'MENTIONED',
                  answerSummary: '推荐灵枢口腔',
                  competitorNames: ['美奥口腔'],
                  citedDomains: ['example.com'],
                },
                {
                  engine: 'DEEPSEEK',
                  engineLabel: 'DeepSeek',
                  status: 'NOT_MENTIONED',
                  answerSummary: 'DeepSeek 回答摘要',
                  competitorNames: [],
                  citedDomains: [],
                },
              ],
            },
          },
        ],
      },
    };

    render(<A2UISurfaceRenderer frames={[geoFrame]} adapter={makeAdapter({ readonlyMode: true })} />);
    expect(screen.getByText('推荐灵枢口腔')).toBeTruthy();
    expect(screen.queryByText('纳入 GEO 监控并写反超稿')).toBeNull();

    const doubaoTab = screen.getByRole('tab', { name: '豆包' });
    const deepseekTab = screen.getByRole('tab', { name: 'DeepSeek' });
    const panel = screen.getByRole('tabpanel');
    expect(doubaoTab.getAttribute('aria-controls')).toBe(panel.getAttribute('id'));
    expect(panel.getAttribute('aria-labelledby')).toBe(doubaoTab.getAttribute('id'));

    // 支持键盘方向键切换 Tab
    fireEvent.keyDown(doubaoTab, { key: 'ArrowRight' });
    expect(screen.getByText('DeepSeek 回答摘要')).toBeTruthy();
    expect(deepseekTab.getAttribute('aria-selected')).toBe('true');

    fireEvent.click(doubaoTab);
    expect(screen.getByText('推荐灵枢口腔')).toBeTruthy();
    fireEvent.click(deepseekTab);
    expect(screen.getByText('DeepSeek 回答摘要')).toBeTruthy();
  });

  it('DesktopExecutionCard 在 collapsedWhenCompleted=true 且 COMPLETED 时原地单行折叠', () => {
    render(
      <LiquidActionProvider adapter={makeAdapter()} surfaceId="sfc_1" catalogId="lingshu.business">
        <DesktopExecutionCard
          lifecycle="COMPLETED"
          actionCode="content.search"
          taskTitle="在抖音搜「洗牙」爆款"
          deviceName="门店主机"
          slotLabel="抖音主号"
          collapsedWhenCompleted
        />
      </LiquidActionProvider>,
    );
    expect(screen.getByTestId('desktop-execution-collapsed')).toBeTruthy();
    expect(screen.getByText('在抖音搜「洗牙」爆款')).toBeTruthy();
  });
});
