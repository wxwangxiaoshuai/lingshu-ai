import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DesktopExecutionCard } from './desktop-execution-card.js';
import { GeoPublishApprovalCard } from './geo-publish-approval-card.js';
import { LiquidActionProvider } from './liquid-action-button.js';
import { LiquidSurfaceFrame } from './liquid-surface-frame.js';

afterEach(cleanup);

const desktop = {
  actionCode: 'content.search' as const,
  taskTitle: '检索门店内容',
  deviceName: '门店主机',
  slotLabel: '主号',
  approvalId: 'hitl_example',
};

describe('工作台卡片的权限与执行结果', () => {
  it('加载期声明忙碌状态，并且没有可点击操作', () => {
    render(<LiquidSurfaceFrame state="skeleton" />);
    expect(screen.getByRole('status').getAttribute('aria-busy')).toBe('true');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each(['COMPLETED', 'FAILED'] as const)('桌面端 %s 状态保留任务详情和目标页面', lifecycle => {
    render(
      <LiquidActionProvider adapter={{}} surfaceId="sfc_desktop" catalogId="lingshu.business">
        <DesktopExecutionCard {...desktop} lifecycle={lifecycle} externalUrl="https://example.com"
          summary="任务执行记录" />
      </LiquidActionProvider>,
    );
    expect(screen.getByText('任务执行记录')).toBeTruthy();
    expect(screen.getByRole('link', { name: '打开目标页面' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '中止任务' })).toBeNull();
  });

  it.each([{ offlineBlocked: true }, { compliancePassed: false }])('阻断时隐藏确认入口 %j', props => {
    render(
      <LiquidActionProvider adapter={{}} surfaceId="sfc_desktop" catalogId="lingshu.business">
        <DesktopExecutionCard {...desktop} {...props} lifecycle="AWAITING_CONFIRM" />
      </LiquidActionProvider>,
    );
    expect(screen.queryByRole('button', { name: '确认存草稿' })).toBeNull();
  });

  it.each(['NEED_HUMAN', 'FAILED', 'PENDING'] as const)('只读发布状态 %s 禁止提交、刷新和重试', state => {
    render(
      <LiquidActionProvider adapter={{}} surfaceId="sfc_confirm" catalogId="lingshu.business">
        <GeoPublishApprovalCard contentId="gsyn_example" channel={state === 'PENDING' ? 'MANUAL_PACK' : 'WECHAT_MP'}
          title="到店活动" summaryPreview="开放预约" compliancePassed approvalId="hitl_example"
          canDecide readonlyMode resolvedState={state} executionId="dexec_99" />
      </LiquidActionProvider>,
    );
    expect(screen.queryByRole('button', { name: /取消发布|刷新二维码|重新发起|提交已发布链接/ })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
