import {
  A2UI_PROTOCOL_VERSION,
  SurfaceIdSchema,
  type A2UIV1Message,
  type AgentTurnId,
  type ProjectedSessionMessage,
} from '@lingshu/shared';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { WorkbenchTurnControlBar, type OffscreenTaskSummary } from '@lingshu/ui';
import { groupMessagesIntoTurns } from './workbench-turn-grouping';
import { WorkbenchComposer } from './WorkbenchComposer';

function makePlanSurface(planId: string, step2Status: 'pending' | 'completed'): A2UIV1Message {
  return {
    version: A2UI_PROTOCOL_VERSION,
    updateComponents: {
      surfaceId: SurfaceIdSchema.parse(`sfc_plan_${planId}`),
      rootComponentId: 'plan_board_root',
      components: [
        {
          id: 'plan_board_root',
          component: 'plan_board',
          props: {
            planId,
            goal: '跨轮多步发布计划',
            steps: [
              { stepId: 's1', title: '生成草稿', ownerLabel: 'AI 总管家', status: 'completed' },
              { stepId: 's2', title: '同步发布', ownerLabel: 'AI 总管家', status: step2Status },
            ],
          },
        },
      ],
    },
  };
}

describe('929 FR-16 / FR-17 / FR-19 液态工作台增量验收单测', () => {
  it('FR-16：同一 surfaceId 跨轮更新归回首次出现槽位，不产生重复卡片且保留最新状态', () => {
    const messages: ProjectedSessionMessage[] = [
      {
        seq: 1,
        role: 'user',
        turnId: 'atrn_1' as AgentTurnId,
        content: '帮我制定并执行发布计划',
        createdAt: '2026-12-26T01:00:00.000Z',
      },
      {
        seq: 2,
        role: 'assistant',
        turnId: 'atrn_1' as AgentTurnId,
        content: '已创建计划。',
        a2uiSurfaces: [makePlanSurface('p_cross', 'pending')],
        createdAt: '2026-12-26T01:00:02.000Z',
      },
      {
        seq: 3,
        role: 'user',
        turnId: 'atrn_2' as AgentTurnId,
        content: '继续执行第二步',
        createdAt: '2026-12-26T01:01:00.000Z',
      },
      {
        seq: 4,
        role: 'assistant',
        turnId: 'atrn_2' as AgentTurnId,
        content: '第二步已完成。',
        a2uiSurfaces: [makePlanSurface('p_cross', 'completed')],
        createdAt: '2026-12-26T01:01:05.000Z',
      },
    ];

    const grouped = groupMessagesIntoTurns(messages);
    const assistantTurns = grouped.filter((g) => g.kind === 'assistant_turn');
    expect(assistantTurns).toHaveLength(2);

    // 首次出现的轮次保留该卡片且包含前后两帧；后续轮次不再重复渲染同一 surfaceId
    const firstTurnCards = assistantTurns[0]!.timeline.filter((b) => b.kind === 'card');
    const secondTurnCards = assistantTurns[1]!.timeline.filter((b) => b.kind === 'card');
    expect(firstTurnCards).toHaveLength(1);
    expect(firstTurnCards[0]!.frames).toHaveLength(2);
    expect(secondTurnCards).toHaveLength(0);
  });

  it('FR-17：离屏待确认任务摘要条按需显现并触发立即审阅与定位回调', () => {
    const onInspect = vi.fn();
    const onLocate = vi.fn();
    const task: OffscreenTaskSummary = {
      kind: 'pending_approval',
      surfaceId: 'sfc_hitl_1',
      title: '生成二店运营邀请链接',
      remainingCount: 2,
      approvalId: 'hitl_1',
    };

    render(
      <WorkbenchTurnControlBar
        embedded
        activeTurn={null}
        offscreenTask={task}
        onInspectOffscreenTask={onInspect}
        onLocateOffscreenTask={onLocate}
      />,
    );

    expect(screen.getByText(/待确认：生成二店运营邀请链接（共 2 项待确认）/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '立即审阅' }));
    expect(onInspect).toHaveBeenCalledWith(task);
    fireEvent.click(screen.getByRole('button', { name: '定位' }));
    expect(onLocate).toHaveBeenCalledWith(task);
  });

  it('FR-19：+ 菜单收敛为上传附件/技能/连接器 3 项（不含素材库），联网搜索支持三态卡片浮层选择', () => {
    const onSelectWebSearchMode = vi.fn();
    const onOpenConnectorPicker = vi.fn();
    render(
      <WorkbenchComposer
        value=""
        onChange={() => {}}
        capabilities={{
          thinkingControl: 'TOGGLEABLE',
          webSearch: { enabled: true },
          modalities: {
            image: { status: 'NATIVE', maxFiles: 5, maxSizeBytes: 5_000_000, allowedMimeTypes: ['image/png'] },
            document: { status: 'BRIDGE', maxFiles: 5, maxSizeBytes: 10_000_000, allowedMimeTypes: ['application/pdf'] },
            audio: { status: 'OFF', maxFiles: 0, maxSizeBytes: 0, allowedMimeTypes: [] },
            video: { status: 'OFF', maxFiles: 0, maxSizeBytes: 0, allowedMimeTypes: [] },
          },
        } as never}
        selectedSkills={[]}
        onAddSkill={() => {}}
        onRemoveSkill={() => {}}
        availableSkills={[]}
        attachments={[]}
        onAddAttachment={() => {}}
        onRemoveAttachment={() => {}}
        thinkingMode="AUTO"
        onToggleThinkingMode={() => {}}
        webSearchMode="AUTO"
        onSelectWebSearchMode={onSelectWebSearchMode}
        onOpenConnectorPicker={onOpenConnectorPicker}
        isStreaming={false}
        sending={false}
        onSend={async () => {}}
        onStop={async () => {}}
      />,
    );

    // 打开 + 菜单：精确包含上传附件/技能/连接器，不含素材库
    fireEvent.click(screen.getByRole('button', { name: '更多输入能力' }));
    expect(screen.getByText('上传附件')).toBeTruthy();
    expect(screen.getByRole('button', { name: '技能' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '连接器' })).toBeTruthy();
    expect(screen.queryByText(/素材库/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '连接器' }));
    expect(onOpenConnectorPicker).toHaveBeenCalledTimes(1);

    // 打开三态联网搜索卡片 Popover 并切换到「开启联网」
    fireEvent.click(screen.getByRole('button', { name: '联网搜索设置' }));
    expect(screen.getByText('自动判断')).toBeTruthy();
    expect(screen.getByText('开启联网')).toBeTruthy();
    expect(screen.getByText('关闭联网')).toBeTruthy();
    fireEvent.click(screen.getByText('开启联网'));
    expect(onSelectWebSearchMode).toHaveBeenCalledWith('ON');
  });
});
