import {
  A2UI_PROTOCOL_VERSION,
  SurfaceIdSchema,
  type A2UIV1Message,
  type AgentTurnId,
  type ProjectedSessionMessage,
} from '@lingshu/shared';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkbenchTurnControlBar, type OffscreenTaskSummary } from '@lingshu/ui';
import { groupMessagesIntoTurns } from './workbench-turn-grouping';
import { WorkbenchComposer } from './WorkbenchComposer';

afterEach(() => {
  cleanup();
});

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

  it('FR-19：+ 菜单仅保留上传本地文件，扩展名跟随能力快照，联网搜索支持三态卡片浮层选择', () => {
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

    // + 菜单只保留上传本地文件；技能与连接器已在输入框底栏，不含素材库
    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    expect(screen.getByRole('button', { name: /上传本地文件/ })).toBeTruthy();
    expect(screen.getByText('图片、文档')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '上传附件' })).toBeNull();
    expect(screen.queryByRole('button', { name: '添加技能' })).toBeNull();
    expect(screen.queryByRole('button', { name: '本轮连接器' })).toBeNull();
    expect(screen.getByRole('button', { name: '技能' })).toBeTruthy();
    expect(screen.queryByText(/素材库/)).toBeNull();
    const picker = document.querySelector('input[type="file"][name="files"]') as HTMLInputElement;
    expect(picker.accept).toBe('.png,.pdf');
    expect(picker.accept).not.toContain('.mp3');
    expect(picker.accept).not.toContain('.mp4');

    // 打开三态联网搜索卡片 Popover 并切换到「开启联网」
    fireEvent.click(screen.getByRole('button', { name: '联网搜索设置' }));
    expect(screen.getByRole('radio', { name: /自动判断/ })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /开启联网/ })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /关闭联网/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /开启联网/ }));
    expect(onSelectWebSearchMode).toHaveBeenCalledWith('ON');
  });

  it('会话空闲时刚发出的首条消息在 8 秒认领窗口内不闪现「排队中 · 1 条」', () => {
    render(
      <WorkbenchComposer
        value=""
        onChange={() => {}}
        selectedSkills={[]}
        availableSkills={[]}
        onAddSkill={() => {}}
        onRemoveSkill={() => {}}
        attachments={[]}
        onAddAttachment={() => {}}
        onRemoveAttachment={() => {}}
        thinkingMode="AUTO"
        onToggleThinkingMode={() => {}}
        webSearchMode="AUTO"
        onSelectWebSearchMode={() => {}}
        onOpenConnectorPicker={() => {}}
        activeTurn={null}
        queuedTurns={[
          {
            turnId: 'atrn_fresh_01' as never,
            threadId: 'athr_fresh_01' as never,
            queueOrder: 1,
            text: '你帮我用抖音搜一下',
            fileCount: 0,
            fileIds: [],
            editable: true,
            createdAt: new Date().toISOString(),
          },
        ]}
        isStreaming={false}
        sending={false}
        onSend={async () => {}}
        onStop={async () => {}}
      />,
    );

    expect(screen.queryByText(/排队中/)).toBeNull();
    expect(screen.queryByText(/排队 #1/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('会话空闲但排队消息滞留超 8 秒时，不展示排队/插入切换并明确告警任务执行服务暂未响应', () => {
    const staleCreatedAt = new Date(Date.now() - 12_000).toISOString();
    render(
      <WorkbenchComposer
        value="帮我搜一下最新爆款"
        onChange={() => {}}
        selectedSkills={[]}
        availableSkills={[]}
        onAddSkill={() => {}}
        onRemoveSkill={() => {}}
        attachments={[]}
        onAddAttachment={() => {}}
        onRemoveAttachment={() => {}}
        thinkingMode="AUTO"
        onToggleThinkingMode={() => {}}
        webSearchMode="AUTO"
        onSelectWebSearchMode={() => {}}
        onOpenConnectorPicker={() => {}}
        activeTurn={null}
        queuedTurns={[
          {
            turnId: 'atrn_stale_01' as never,
            threadId: 'athr_stale_01' as never,
            queueOrder: 1,
            text: '帮我搜一下最新爆款',
            fileCount: 0,
            fileIds: [],
            editable: true,
            createdAt: staleCreatedAt,
          },
        ]}
        isStreaming={false}
        sending={false}
        onSend={async () => {}}
        onStop={async () => {}}
      />,
    );

    // 无运行中任务时不展示发送方式切换
    expect(screen.queryByText('排队发送')).toBeNull();
    expect(screen.queryByText('插入补充')).toBeNull();
    // 问题 1 回归：滞留超过 8 秒必须明确告警，不再误导为正常排队
    expect(screen.getByRole('alert').textContent).toContain('未被后台执行服务接管');
    expect(screen.getByText(/任务执行服务暂未响应/)).toBeTruthy();
  });

  it('activeTurn 运行中默认排队发送，工具行不出现排队/插入切换，且不误报服务未响应', () => {
    render(
      <WorkbenchComposer
        value="补充一条说明"
        onChange={() => {}}
        selectedSkills={[]}
        availableSkills={[]}
        onAddSkill={() => {}}
        onRemoveSkill={() => {}}
        attachments={[]}
        onAddAttachment={() => {}}
        onRemoveAttachment={() => {}}
        thinkingMode="AUTO"
        onToggleThinkingMode={() => {}}
        webSearchMode="AUTO"
        onSelectWebSearchMode={() => {}}
        onOpenConnectorPicker={() => {}}
        activeTurn={{
          turnId: 'atrn_running_01' as never,
          threadId: 'athr_running_01' as never,
          status: 'RUNNING',
          waitKind: null,
          deadlineAt: null,
          pendingSteersCount: 0,
        }}
        queuedTurns={[
          {
            turnId: 'atrn_queued_02' as never,
            threadId: 'athr_running_01' as never,
            queueOrder: 2,
            text: '顺便看下客单价',
            fileCount: 0,
            fileIds: [],
            editable: true,
            createdAt: new Date(Date.now() - 15_000).toISOString(),
          },
        ]}
        isStreaming
        sending={false}
        onSend={async () => {}}
        onStop={async () => {}}
        onEditQueuedTurn={async () => true}
        onWithdrawQueuedTurn={async () => {}}
        onSteerQueuedTurn={async () => {}}
      />,
    );

    expect(screen.queryByText('排队发送')).toBeNull();
    expect(screen.queryByText('插入补充')).toBeNull();
    expect(screen.getByRole('button', { name: '发送并排队' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '补充到当前任务' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
