import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentCollabStage, type AgentCollabStep } from './agent-collab-stage.js';
import { AgentMechaAvatar } from './agent-mecha-avatar.js';
import { AgentTeamCard } from './agent-team-card.js';
import { MECHA_ROLE_PALETTES, type AgentMechaRole } from './mecha-parts.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const COLLAB_STEPS: readonly AgentCollabStep[] = [
  { id: 'plan', label: '分工', activeRole: 'orchestrator', headline: '总管家拆解目标', deliverable: '活动目标清单' },
  { id: 'draft', label: '撰写', activeRole: 'acquisition', headline: '获客官撰写初稿', deliverable: '活动邀约初稿' },
  { id: 'review', label: '审校', activeRole: 'legal', headline: '法务官合规审校', deliverable: '风险替换建议' },
  { id: 'summary', label: '汇总', activeRole: 'orchestrator', headline: '总管家汇总定稿', deliverable: '待确认方案' },
];

describe('AgentMechaAvatar', () => {
  it('10 位官方数字员工均正常渲染，非装饰模式暴露中文 aria-label', () => {
    const roles = Object.keys(MECHA_ROLE_PALETTES) as AgentMechaRole[];
    expect(roles).toHaveLength(10);

    for (const role of roles) {
      const { unmount } = render(<AgentMechaAvatar roleCode={role} decorative={false} />);
      expect(screen.getByRole('img', { name: `${MECHA_ROLE_PALETTES[role].label}机甲形象` })).toBeTruthy();
      unmount();
    }
  });

  it('未知编码及已退役 growth_trial 自动回退至 AiRobotAvatar 且默认装饰模式 aria-hidden', () => {
    for (const code of ['unknown_agent_xyz', 'growth_trial']) {
      const { container, unmount } = render(<AgentMechaAvatar roleCode={code} />);
      const root = container.firstElementChild;
      expect(root?.getAttribute('aria-hidden')).toBe('true');
      expect(container.querySelector('svg')).toBeTruthy();
      unmount();
    }
  });
});

describe('AgentCollabStage', () => {
  it('默认静止不自动流转，鼠标移入对应机甲触发高亮与眨眼，移出恢复静止，并始终保留主次入口', () => {
    const onPrimary = vi.fn();
    const onSecondary = vi.fn();
    const { container } = render(
      <AgentCollabStage
        title="AI 经营总管家"
        description="统筹拆解经营目标"
        primaryActionLabel="进入工作台"
        onPrimaryAction={onPrimary}
        secondaryActionLabel="查看档案"
        onSecondaryAction={onSecondary}
      />,
    );

    expect(screen.queryByRole('button', { name: '看协作示例' })).toBeNull();
    const section = container.querySelector('section.team-lead');
    expect(section?.getAttribute('data-active')).toBeNull();

    const leftPlatform = container.querySelector('[data-platform-index="1"]')!;
    const rightPlatform = container.querySelector('[data-platform-index="2"]')!;
    fireEvent.pointerEnter(leftPlatform);
    expect(section?.getAttribute('data-active')).toBe('1');

    fireEvent.pointerEnter(rightPlatform);
    expect(section?.getAttribute('data-active')).toBe('2');

    fireEvent.pointerLeave(rightPlatform);
    expect(section?.getAttribute('data-active')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /进入工作台/ }));
    fireEvent.click(screen.getByRole('button', { name: /查看档案/ }));
    expect(onPrimary).toHaveBeenCalledTimes(1);
    expect(onSecondary).toHaveBeenCalledTimes(1);
  });
});

describe('AgentTeamCard', () => {
  it('支持随时待命、按次雇佣、未包含三态及声明式动作/静态提示', () => {
    const onAction = vi.fn();
    render(
      <>
        <AgentTeamCard
          roleCode="acquisition"
          name="获客官"
          description="策划推广内容"
          availability="ready"
          onAction={onAction}
        />
        <AgentTeamCard
          roleCode="legal"
          name="AI 法务官"
          description="合规审查"
          availability="metered"
          onAction={onAction}
        />
        <AgentTeamCard
          roleCode="live_host"
          name="数字人直播场控"
          description="直播互动"
          availability="unavailable"
          staticHint="联系管理员升级"
        />
      </>,
    );

    expect(screen.getByText('随时待命')).toBeTruthy();
    expect(screen.getByText('按次雇佣')).toBeTruthy();
    expect(screen.getByText('未包含')).toBeTruthy();
    expect(screen.getByText('联系管理员升级')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '让总管家安排获客官' }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});
