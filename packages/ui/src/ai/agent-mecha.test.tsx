import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentCollabStage, type AgentCollabStep } from './agent-collab-stage.js';
import { AgentMechaAvatar } from './agent-mecha-avatar.js';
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
  it('11 位官方数字员工均正常渲染，非装饰模式暴露中文 aria-label', () => {
    const roles = Object.keys(MECHA_ROLE_PALETTES) as AgentMechaRole[];
    expect(roles).toHaveLength(11);

    for (const role of roles) {
      const { unmount } = render(<AgentMechaAvatar roleCode={role} decorative={false} />);
      expect(screen.getByRole('img', { name: `${MECHA_ROLE_PALETTES[role].label}机甲形象` })).toBeTruthy();
      unmount();
    }
  });

  it('未知编码自动回退至 AiRobotAvatar 且默认装饰模式 aria-hidden', () => {
    const { container } = render(<AgentMechaAvatar roleCode="unknown_agent_xyz" />);
    const root = container.firstElementChild;
    expect(root?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('svg')).toBeTruthy();
  });
});

describe('AgentCollabStage', () => {
  it('初始静止，点击「看协作示例」后自动步进，手选步骤停步，按 Esc 关闭并归还焦点', async () => {
    vi.useFakeTimers();
    const onPrimary = vi.fn();
    render(
      <AgentCollabStage
        title="AI 经营总管家"
        description="统筹拆解经营目标"
        primaryActionLabel="找 TA 干活"
        onPrimaryAction={onPrimary}
        steps={COLLAB_STEPS}
      />,
    );

    const demoBtn = screen.getByRole('button', { name: '看协作示例' });
    expect(screen.queryByRole('tablist', { name: '协作步骤' })).toBeNull();

    fireEvent.click(demoBtn);
    expect(screen.getByText('总管家拆解目标')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(3800);
    });
    expect(screen.getByText('获客官撰写初稿')).toBeTruthy();

    // 手选第 3 步后停止自动推进
    fireEvent.click(screen.getByRole('tab', { name: '3. 审校' }));
    expect(screen.getByText('法务官合规审校')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByText('法务官合规审校')).toBeTruthy();

    // 按 Esc 关闭示例并归还焦点
    fireEvent.keyDown(window, { key: 'Escape' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole('tablist', { name: '协作步骤' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '看协作示例' }));
  });
});
